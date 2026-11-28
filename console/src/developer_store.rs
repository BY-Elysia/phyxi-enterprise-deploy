//! Local developer identities, team invitations and project-scoped credentials.
use crate::{
    workspace_store::{checked_name, digest, list},
    Error, Result, Store,
};
use axum::http::StatusCode;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

fn denied() -> Error {
    Error(StatusCode::FORBIDDEN, "没有此项目的访问权限".into())
}
pub fn invalid_invite() -> Error {
    Error(
        StatusCode::BAD_REQUEST,
        "激活链接已使用、过期或已撤销".into(),
    )
}
pub fn unauthorized() -> Error {
    Error(StatusCode::UNAUTHORIZED, "请登录开发者中心".into())
}
pub fn secret() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn check_access(
    db: &rusqlite::Connection,
    account: &str,
    member: &str,
    workspace: &str,
) -> Result<()> {
    let ok:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM project_members p JOIN workspace_members m USING(member) WHERE m.account=? AND p.member=? AND p.workspace=? AND p.enabled=1)",params![account,member,workspace],|r|r.get(0))?;
    if ok {
        Ok(())
    } else {
        Err(denied())
    }
}
impl Store {
    pub fn available_teams(&self) -> Result<Vec<Value>> {
        Ok(list(
            &self.0.lock().unwrap(),
            "SELECT t.id,t.name,coalesce((SELECT json_extract(contract,'$.name') FROM workspace_releases WHERE workspace=t.workspace ORDER BY revision DESC LIMIT 1),'') AS origin FROM workspace_teams t ORDER BY name,id",
            &[],
        )?)
    }
    pub fn team_projects(&self, team: &str) -> Result<Vec<Value>> {
        Ok(list(&self.0.lock().unwrap(),"SELECT r.workspace AS id,json_extract(r.contract,'$.name') AS name,
            EXISTS(SELECT 1 FROM team_projects g WHERE g.team=?1 AND g.workspace=r.workspace) AS granted
            FROM workspace_releases r WHERE r.revision=(SELECT max(revision) FROM workspace_releases WHERE workspace=r.workspace) ORDER BY name,id",&[&team])?)
    }
    pub fn grant_project(&self, workspace: &str, team: &str, grant: bool) -> Result<()> {
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        if grant {
            let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM workspace_teams WHERE id=?1) AND EXISTS(SELECT 1 FROM workspace_releases WHERE workspace=?2)",params![team,workspace],|r|r.get(0))?;
            if !exists {
                return Err("团队或已发布项目不存在".to_owned().into());
            }
            tx.execute(
                "INSERT OR IGNORE INTO team_projects VALUES(?,?)",
                params![team, workspace],
            )?;
        } else {
            tx.execute(
                "DELETE FROM team_projects WHERE team=? AND workspace=?",
                params![team, workspace],
            )?;
            tx.execute("UPDATE workspace_keys SET digest=NULL WHERE workspace=?1 AND member IN(SELECT member FROM workspace_members WHERE team=?2)",params![workspace,team])?;
        }
        tx.commit()?;
        Ok(())
    }
    pub fn activation(&self, workspace: &str, member: &str) -> Result<String> {
        let token = secret();
        let n=self.0.lock().unwrap().execute("INSERT INTO developer_invites(member,digest,expires)
            SELECT m.member,?3,unixepoch()+86400 FROM workspace_members m JOIN team_projects g ON g.team=m.team
            WHERE g.workspace=?1 AND m.member=?2 AND m.enabled=1 AND m.account IS NULL
            ON CONFLICT(member) DO UPDATE SET digest=excluded.digest,expires=excluded.expires",params![workspace,member,digest(&token)])?;
        if n == 0 {
            return Err("请为尚未激活的在用成员生成链接".to_owned().into());
        }
        Ok(token)
    }
    pub fn invitation_valid(&self, token: &str) -> Result<bool> {
        Ok(self.0.lock().unwrap().query_row("SELECT EXISTS(SELECT 1 FROM developer_invites i JOIN workspace_members m USING(member) WHERE i.digest=? AND i.expires>unixepoch() AND m.account IS NULL AND m.enabled=1)",[digest(token)],|r|r.get(0))?)
    }
    pub fn password_for_login(&self, login: &str) -> Result<Option<(String, String)>> {
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        tx.execute(
            "DELETE FROM developer_attempts WHERE since<unixepoch()-60",
            [],
        )?;
        let found = tx
            .query_row(
                "SELECT id,password_hash FROM developer_accounts WHERE login=? COLLATE NOCASE",
                [login],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if found.is_some() {
            tx.execute("INSERT INTO developer_attempts VALUES(lower(?),1,unixepoch()) ON CONFLICT(login) DO UPDATE SET attempts=attempts+1",[login])?;
            let count: i64 = tx.query_row(
                "SELECT attempts FROM developer_attempts WHERE login=lower(?)",
                [login],
                |r| r.get(0),
            )?;
            tx.commit()?;
            if count > 8 {
                return Err(Error(
                    StatusCode::TOO_MANY_REQUESTS,
                    "尝试过多，请一分钟后再试".into(),
                ));
            }
        }
        Ok(found)
    }
    pub fn developer_signin(
        &self,
        login: &str,
        existing: Option<&str>,
        hash: Option<&str>,
        invite: Option<&str>,
    ) -> Result<String> {
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        let account = if let Some(id) = existing {
            id.to_owned()
        } else {
            let id = uuid::Uuid::new_v4().to_string();
            if invite.is_none() {
                return Err(unauthorized());
            }
            if tx.execute(
                "INSERT OR IGNORE INTO developer_accounts VALUES(?,?,?)",
                params![id, login, hash.ok_or_else(unauthorized)?],
            )? == 0
            {
                return Err("此登录名已注册，请使用现有账号密码加入".to_owned().into());
            }
            id
        };
        if let Some(invite) = invite {
            let member:String=tx.query_row("DELETE FROM developer_invites WHERE digest=? AND expires>unixepoch() RETURNING member",[digest(invite)],|r|r.get(0)).optional()?.ok_or_else(invalid_invite)?;
            if tx.query_row("SELECT EXISTS(SELECT 1 FROM workspace_members WHERE account=?1 AND team=(SELECT team FROM workspace_members WHERE member=?2))",params![account,member],|r|r.get::<_,bool>(0))?{
                return Err("此账号已是该团队成员".to_owned().into());
            }
            if tx.execute("UPDATE workspace_members SET account=? WHERE member=? AND enabled=1 AND account IS NULL",params![account,member])?!=1{return Err(invalid_invite())}
        }
        let token = secret();
        tx.execute(
            "DELETE FROM developer_sessions WHERE expires<=unixepoch()",
            [],
        )?;
        tx.execute(
            "INSERT INTO developer_sessions VALUES(?,?,unixepoch()+28800)",
            params![digest(&token), account],
        )?;
        tx.execute(
            "DELETE FROM developer_attempts WHERE login=lower(?)",
            [login],
        )?;
        tx.commit()?;
        Ok(token)
    }
    pub fn developer_identity(&self, session: &str) -> Result<(String, String)> {
        self.0.lock().unwrap().query_row("SELECT a.id,a.login FROM developer_sessions s JOIN developer_accounts a ON a.id=s.account WHERE s.digest=? AND s.expires>unixepoch()",[digest(session)],|r|Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or_else(unauthorized)
    }
    pub fn developer_logout(&self, session: &str) -> Result<()> {
        self.0.lock().unwrap().execute(
            "DELETE FROM developer_sessions WHERE digest=?",
            [digest(session)],
        )?;
        Ok(())
    }
    pub fn developer_projects(&self, account: &str) -> Result<Vec<Value>> {
        Ok(list(&self.0.lock().unwrap(),"SELECT p.member,p.workspace,t.name AS team,json_extract(r.contract,'$.name') AS name,json_extract(r.contract,'$.model') AS model FROM project_members p JOIN workspace_members m USING(member) JOIN workspace_teams t ON t.id=p.team JOIN workspace_releases r ON r.workspace=p.workspace WHERE m.account=? AND p.enabled=1 AND r.revision=(SELECT max(revision) FROM workspace_releases WHERE workspace=p.workspace) ORDER BY name,team",&[&account])?)
    }
    pub fn developer_access(&self, account: &str, member: &str, workspace: &str) -> Result<()> {
        check_access(&self.0.lock().unwrap(), account, member, workspace)
    }

    pub fn developer_usage(
        &self,
        account: &str,
        member: &str,
        workspace: &str,
        days: u8,
    ) -> Result<Value> {
        if !matches!(days, 1 | 7 | 30) {
            return Err("请选择近 1、7 或 30 天".to_string().into());
        }
        let db = self.0.lock().unwrap();
        check_access(&db, account, member, workspace)?;
        let until: i64 = db.query_row("SELECT unixepoch()", [], |r| r.get(0))?;
        let since = until - i64::from(days) * 86400 + 1;
        let filter = "WHERE workspace=?1 AND member=?2 AND time BETWEEN ?3 AND ?4";
        let bind: &[&dyn rusqlite::ToSql] = &[&workspace, &member, &since, &until];
        let analytics = crate::usage_analytics::aggregate(
            &db,
            filter,
            bind,
            since,
            until,
            crate::usage_analytics::Grouping::Key,
        )?;
        let recent=list(&db,&format!("SELECT id,time,model,key_name,status,reason,finish_reason,duration_ms,ttft_us,reasoning_us,content_us,generation_tps,input_tokens,output_tokens FROM request_timings {filter} AND route LIKE '%/chat/completions' ORDER BY time DESC,cursor DESC LIMIT 30"),bind)?;
        Ok(json!({"totals":analytics["totals"],"keys":analytics["groups"],"recent":recent}))
    }
    pub fn developer_key(
        &self,
        account: &str,
        member: &str,
        workspace: &str,
        label: &str,
        hash: &str,
        suffix: &str,
    ) -> Result<Value> {
        let label = if label.trim().is_empty() {
            "个人密钥"
        } else {
            checked_name(label)?
        };
        if hash.len() != 64
            || suffix.len() != 4
            || !hash
                .bytes()
                .chain(suffix.bytes())
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err("密钥格式无效".to_owned().into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let n=self.0.lock().unwrap().execute("INSERT OR IGNORE INTO workspace_keys(id,workspace,member,label,digest,suffix)
            SELECT ?1,g.workspace,m.member,?4,?5,?6 FROM workspace_members m JOIN team_projects g ON g.team=m.team WHERE m.account=?7 AND m.member=?3 AND m.enabled=1 AND g.workspace=?2",
            params![id,workspace,member,label,hash,suffix,account])?;
        if n != 1 {
            return Err(denied());
        }
        Ok(json!({"id":id}))
    }
    pub fn developer_revoke(&self, account: &str, key: &str) -> Result<()> {
        let n=self.0.lock().unwrap().execute("UPDATE workspace_keys SET digest=NULL WHERE id=?1 AND EXISTS(SELECT 1 FROM workspace_members m JOIN team_projects g ON g.team=m.team WHERE m.account=?2 AND m.enabled=1 AND m.member=workspace_keys.member AND g.workspace=workspace_keys.workspace)",params![key,account])?;
        if n == 0 {
            return Err(denied());
        }
        Ok(())
    }
}
