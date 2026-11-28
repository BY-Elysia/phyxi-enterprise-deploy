//! Published workspace contracts, personally owned credentials and inference accounting.
use crate::{catalog::Catalog, store::Store};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub const SCHEMA:&str = "
CREATE TABLE IF NOT EXISTS workspace_releases(workspace TEXT NOT NULL, revision INTEGER NOT NULL, contract TEXT NOT NULL, PRIMARY KEY(workspace,revision));
CREATE TABLE IF NOT EXISTS workspace_members(workspace TEXT NOT NULL,member TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(workspace,member));
CREATE TABLE IF NOT EXISTS workspace_keys(id TEXT PRIMARY KEY, workspace TEXT NOT NULL, member TEXT NOT NULL, label TEXT NOT NULL, digest TEXT UNIQUE, created INTEGER NOT NULL DEFAULT(unixepoch()), expires INTEGER, last_used INTEGER);
CREATE INDEX IF NOT EXISTS workspace_keys_by_owner ON workspace_keys(workspace,member);
CREATE TABLE IF NOT EXISTS api_requests(id TEXT PRIMARY KEY,time INTEGER NOT NULL DEFAULT(unixepoch()),workspace TEXT,member TEXT,key_id TEXT,revision INTEGER,deployment TEXT,model TEXT,route TEXT NOT NULL,status INTEGER NOT NULL,reason TEXT,duration_ms INTEGER NOT NULL,input_tokens INTEGER,output_tokens INTEGER);
CREATE INDEX IF NOT EXISTS api_requests_by_time ON api_requests(time);
CREATE INDEX IF NOT EXISTS api_requests_by_workspace ON api_requests(workspace,time);
CREATE TABLE IF NOT EXISTS workspace_teams(workspace TEXT NOT NULL,id TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(workspace,id),UNIQUE(workspace,name));
";
type DbResult<T> = rusqlite::Result<T>;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Issue {
    #[serde(default)]
    pub member: String,
    #[serde(default)]
    pub label: String,
    pub expires: Option<i64>,
}
#[derive(Clone, Serialize)]
pub struct Identity {
    pub member_name: String,
    pub team_name: String,
    pub key_name: String,
    pub member: String,
    pub key_id: String,
    pub workspace: String,
}
pub struct UsageEvent {
    pub id: String,
    pub identity: Option<Identity>,
    pub revision: Option<i64>,
    pub deployment: Option<String>,
    pub model: Option<String>,
    pub route: String,
    pub status: u16,
    pub reason: Option<String>,
    pub duration_ms: u64,
    pub input: Option<u64>,
    pub output: Option<u64>,
    pub cached: Option<u64>,
    pub ttft_us: Option<u64>,
    pub reasoning_us: Option<u64>,
    pub content_us: Option<u64>,
    pub finishes: std::collections::BTreeSet<String>,
    pub decode_us: Option<u64>,
}
#[derive(Deserialize, Default)]
pub struct Filters {
    pub member: Option<String>,
    pub workspace: Option<String>,
    pub since: Option<i64>,
    pub until: Option<i64>,
    pub before: Option<i64>,
    #[serde(default)]
    pub requests_only: bool,
    pub model: Option<String>,
    pub group_by: Option<crate::usage_analytics::Grouping>,
}
pub(crate) fn digest(key: &str) -> String {
    format!("{:x}", Sha256::digest(key.as_bytes()))
}
pub(crate) fn list(
    db: &rusqlite::Connection,
    sql: &str,
    bind: &[&dyn rusqlite::ToSql],
) -> DbResult<Vec<Value>> {
    let mut q = db.prepare(sql)?;
    let names = q
        .column_names()
        .into_iter()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    let rows = q.query_map(bind, |r| {
        let mut row = serde_json::Map::new();
        for (i, name) in names.iter().enumerate() {
            use rusqlite::types::ValueRef::*;
            let v = match r.get_ref(i)? {
                Text(s) => json!(String::from_utf8_lossy(s)),
                Integer(n) => json!(n),
                Real(n) => json!(n),
                _ => Value::Null,
            };
            row.insert(name.clone(), v);
        }
        Ok(Value::Object(row))
    })?;
    rows.collect()
}
pub fn migrate_teams(db: &mut rusqlite::Connection) -> DbResult<()> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let migrated: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('workspace_members') WHERE name='team')",
        [],
        |r| r.get(0),
    )?;
    if !migrated {
        tx.execute_batch("ALTER TABLE workspace_members ADD COLUMN team TEXT NOT NULL DEFAULT 'legacy';
            ALTER TABLE workspace_members ADD COLUMN name TEXT NOT NULL DEFAULT '';
            INSERT INTO workspace_teams(workspace,id,name) SELECT DISTINCT workspace,'legacy','原有成员' FROM workspace_members;
            UPDATE workspace_members SET name=member;
            CREATE UNIQUE INDEX workspace_member_names ON workspace_members(workspace,team,name);
            ALTER TABLE api_requests ADD COLUMN member_name TEXT;
            ALTER TABLE api_requests ADD COLUMN team_name TEXT;
            UPDATE api_requests SET member_name=member,team_name='原有成员' WHERE EXISTS(SELECT 1 FROM workspace_members m WHERE m.workspace=api_requests.workspace AND m.member=api_requests.member);")?;
    }
    let has_grants: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='team_projects')",
        [],
        |r| r.get(0),
    )?;
    if !has_grants {
        // Legacy IDs could repeat across projects. Preserve the first identity and re-key
        // the others with their keys and historical references in the same transaction.
        tx.execute_batch("CREATE TEMP TABLE team_remap AS SELECT workspace,id,lower(hex(randomblob(16))) fresh FROM
            (SELECT *, row_number() OVER(PARTITION BY id ORDER BY workspace) n FROM workspace_teams) WHERE n>1;
            UPDATE workspace_members AS m SET team=r.fresh FROM team_remap r WHERE m.workspace=r.workspace AND m.team=r.id;
            UPDATE workspace_teams AS t SET id=r.fresh FROM team_remap r WHERE t.workspace=r.workspace AND t.id=r.id;
            DROP TABLE team_remap;
            CREATE TEMP TABLE person_remap AS SELECT workspace,member,lower(hex(randomblob(16))) fresh FROM
            (SELECT *,row_number() OVER(PARTITION BY member ORDER BY workspace) n FROM workspace_members) WHERE n>1;
            UPDATE workspace_keys AS k SET member=r.fresh FROM person_remap r WHERE k.workspace=r.workspace AND k.member=r.member;
            UPDATE api_requests AS a SET member=r.fresh FROM person_remap r WHERE a.workspace=r.workspace AND a.member=r.member;
            UPDATE workspace_members AS m SET member=r.fresh FROM person_remap r WHERE m.workspace=r.workspace AND m.member=r.member;
            DROP TABLE person_remap;
            CREATE UNIQUE INDEX teams_identity ON workspace_teams(id);
            CREATE UNIQUE INDEX members_identity ON workspace_members(member);
            CREATE TABLE team_projects(team TEXT NOT NULL,workspace TEXT NOT NULL,PRIMARY KEY(team,workspace));
            INSERT INTO team_projects SELECT id,workspace FROM workspace_teams;
            CREATE VIEW project_members AS SELECT g.workspace,m.team,m.member,m.name,m.enabled FROM workspace_members m JOIN team_projects g ON g.team=m.team;
            ALTER TABLE workspace_keys ADD COLUMN suffix TEXT;
            CREATE TABLE developer_accounts(id TEXT PRIMARY KEY,login TEXT NOT NULL UNIQUE COLLATE NOCASE,password_hash TEXT NOT NULL);
            ALTER TABLE workspace_members ADD COLUMN account TEXT;
            CREATE INDEX members_account ON workspace_members(account);
            CREATE TABLE developer_invites(member TEXT PRIMARY KEY,digest TEXT NOT NULL UNIQUE,expires INTEGER NOT NULL);
            ALTER TABLE api_requests ADD COLUMN key_name TEXT;
            UPDATE api_requests SET key_name=(SELECT label FROM workspace_keys WHERE id=api_requests.key_id) WHERE key_id IS NOT NULL;
            CREATE INDEX api_requests_key_time ON api_requests(key_id,time);")?;
    }
    if !tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('api_requests') WHERE name='cached_tokens')",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        tx.execute_batch("ALTER TABLE api_requests ADD COLUMN cached_tokens INTEGER")?;
    }
    if !tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('api_requests') WHERE name='ttft_us')",
        [],
        |row| row.get::<_, bool>(0),
    )? {
        tx.execute_batch(
            "ALTER TABLE api_requests ADD COLUMN ttft_us INTEGER;
                          ALTER TABLE api_requests ADD COLUMN decode_us INTEGER;",
        )?;
    }
    if !tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('api_requests') WHERE name='content_us')",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        tx.execute_batch(
            "ALTER TABLE api_requests ADD COLUMN reasoning_us INTEGER;
            ALTER TABLE api_requests ADD COLUMN content_us INTEGER;
            ALTER TABLE api_requests ADD COLUMN finish_reason TEXT;",
        )?;
    }
    tx.execute_batch("CREATE VIEW IF NOT EXISTS request_timings AS
        SELECT rowid AS cursor, *, CASE WHEN status BETWEEN 200 AND 299 AND decode_us>0 AND output_tokens>1
            THEN 1000000.0*(output_tokens-1)/decode_us END AS generation_tps FROM api_requests;")?;
    tx.execute_batch("CREATE TEMP TABLE IF NOT EXISTS developer_sessions(digest TEXT PRIMARY KEY,account TEXT NOT NULL,expires INTEGER NOT NULL);
        CREATE TEMP TABLE IF NOT EXISTS developer_attempts(login TEXT PRIMARY KEY,attempts INTEGER NOT NULL,since INTEGER NOT NULL);")?;
    tx.commit()
}
pub(crate) fn checked_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() || name.len() > 160 || name.chars().any(char::is_control) {
        return Err("名称须为 1–160 字节".into());
    }
    Ok(name)
}
impl Store {
    pub fn teams(&self, workspace: &str) -> DbResult<Vec<Value>> {
        list(&self.0.lock().unwrap(),
            "SELECT t.id,t.name,count(m.member) AS members FROM team_projects g JOIN workspace_teams t ON t.id=g.team LEFT JOIN workspace_members m ON m.team=t.id WHERE g.workspace=? GROUP BY t.id,t.name ORDER BY t.name", &[&workspace])
    }
    pub fn team_members(&self, workspace: &str, team: &str) -> DbResult<Vec<Value>> {
        list(&self.0.lock().unwrap(),
            "SELECT p.member AS id,p.name,p.enabled,(a.id IS NOT NULL) AS activated,a.login,count(CASE WHEN k.digest NOT LIKE 'invite:%' AND (k.expires IS NULL OR k.expires>unixepoch()) THEN 1 END) AS keys,count(CASE WHEN k.digest LIKE 'invite:%' AND k.created+86400>unixepoch() AND (k.expires IS NULL OR k.expires>unixepoch()) THEN 1 END) AS pending,max(k.last_used) AS last_used FROM project_members p JOIN workspace_members m ON m.member=p.member LEFT JOIN developer_accounts a ON a.id=m.account LEFT JOIN workspace_keys k ON k.workspace=p.workspace AND k.member=p.member WHERE p.workspace=? AND p.team=? GROUP BY p.member,p.name,p.enabled ORDER BY p.name", &[&workspace,&team])
    }
    pub fn create_team(&self, workspace: &str, name: &str) -> Result<Value, String> {
        let name = checked_name(name)?;
        let id = uuid::Uuid::new_v4().to_string();
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction().map_err(|e| e.to_string())?;
        let n = tx.execute("INSERT OR IGNORE INTO workspace_teams(workspace,id,name) SELECT ?1,?2,?3 WHERE EXISTS(SELECT 1 FROM workspace_releases WHERE workspace=?1)", params![workspace,id,name]).map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("项目不存在或团队名称已使用".into());
        }
        tx.execute(
            "INSERT INTO team_projects(team,workspace) VALUES(?,?)",
            params![id, workspace],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(json!({"id":id,"name":name}))
    }
    pub fn add_team_member(
        &self,
        workspace: &str,
        team: &str,
        name: &str,
    ) -> Result<Value, String> {
        let name = checked_name(name)?;
        let id = uuid::Uuid::new_v4().to_string();
        let n = self.0.lock().unwrap().execute("INSERT OR IGNORE INTO workspace_members(workspace,member,team,name) SELECT t.workspace,?2,?3,?4 FROM workspace_teams t JOIN team_projects g ON g.team=t.id WHERE g.workspace=?1 AND t.id=?3", params![workspace,id,team,name]).map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("团队不存在或成员名称已使用".into());
        }
        Ok(json!({"id":id,"name":name}))
    }
    pub fn remove_team_member(&self, workspace: &str, team: &str, member: &str) -> DbResult<bool> {
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        let n = tx.execute(
            "DELETE FROM workspace_members WHERE team=?2 AND member=?3 AND EXISTS(SELECT 1 FROM team_projects WHERE workspace=?1 AND team=?2)",
            params![workspace, team, member],
        )?;
        if n == 1 {
            tx.execute("DELETE FROM developer_invites WHERE member=?", [member])?;
            tx.execute("DELETE FROM workspace_keys WHERE member=?", [member])?;
        }
        tx.commit()?;
        Ok(n == 1)
    }
    pub fn remove_empty_team(&self, workspace: &str, team: &str) -> DbResult<bool> {
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        let n=tx.execute("DELETE FROM workspace_teams WHERE id=?2 AND EXISTS(SELECT 1 FROM team_projects WHERE workspace=?1 AND team=?2) AND NOT EXISTS(SELECT 1 FROM workspace_members WHERE team=?2)", params![workspace,team])?;
        if n == 1 {
            tx.execute("DELETE FROM team_projects WHERE team=?", [team])?;
        }
        tx.commit()?;
        Ok(n == 1)
    }
    pub fn member_directory(&self) -> DbResult<Vec<Value>> {
        list(
            &self.0.lock().unwrap(),
            "SELECT workspace,team,member,name FROM workspace_members ORDER BY name",
            &[],
        )
    }
    pub fn set_member_enabled(&self, w: &str, member: &str, enabled: bool) -> DbResult<usize> {
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        let n = tx.execute(
            "UPDATE workspace_members SET enabled=?3 WHERE member=?2 AND EXISTS(SELECT 1 FROM team_projects WHERE workspace=?1 AND team=workspace_members.team)",
            params![w, member, enabled],
        )?;
        if !enabled && n == 1 {
            tx.execute("DELETE FROM developer_invites WHERE member=?", [member])?;
            tx.execute(
                "UPDATE workspace_keys SET digest=NULL WHERE member=?",
                [member],
            )?;
        }
        tx.commit()?;
        Ok(n)
    }
    pub fn published_reference(&self, kind: &str, id: &str) -> DbResult<bool> {
        self.0.lock().unwrap().query_row("SELECT EXISTS(SELECT 1 FROM workspace_releases r WHERE revision=(SELECT max(revision) FROM workspace_releases WHERE workspace=r.workspace) AND CASE ?1 WHEN 'deployments' THEN json_extract(contract,'$.deployment') WHEN 'gateways' THEN json_extract(contract,'$.gateway') END=?2)",params![kind,id],|r|r.get(0))
    }
    pub fn delete_workspace(&self, cat: &Catalog, id: &str) -> DbResult<()> {
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        tx.execute("DELETE FROM workspace_keys WHERE workspace=?", [id])?;
        tx.execute("DELETE FROM team_projects WHERE workspace=?", [id])?;
        tx.execute("DELETE FROM workspace_releases WHERE workspace=?", [id])?;
        tx.execute(
            "UPDATE settings SET value=?1 WHERE key='catalog-v1'",
            [json!(cat).to_string()],
        )?;
        tx.commit()
    }
    pub fn save_catalog_with_release(
        &self,
        cat: &Catalog,
        id: &str,
        contract: &Value,
    ) -> DbResult<()> {
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction()?;
        tx.execute("INSERT INTO settings(key,value) VALUES('catalog-v1',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[json!(cat).to_string()])?;
        tx.execute("INSERT INTO workspace_releases SELECT ?1,1,?2 WHERE NOT EXISTS(SELECT 1 FROM workspace_releases WHERE workspace=?1)",params![id,contract.to_string()])?;
        tx.commit()
    }
    pub fn release(&self, id: &str) -> DbResult<Option<(i64, Value)>> {
        self.0.lock().unwrap().query_row("SELECT revision,contract FROM workspace_releases WHERE workspace=? ORDER BY revision DESC LIMIT 1",[id],|r|{let raw:String=r.get(1)?;Ok((r.get(0)?,serde_json::from_str(&raw).map_err(|e|rusqlite::Error::FromSqlConversionFailure(1,rusqlite::types::Type::Text,Box::new(e)))?))}).optional()
    }
    pub fn publish_workspace(
        &self,
        id: &str,
        contract: &Value,
        expected: i64,
    ) -> Result<i64, String> {
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction().map_err(|e| e.to_string())?;
        let (rev,old):(i64,String)=tx.query_row("SELECT revision,contract FROM workspace_releases WHERE workspace=? ORDER BY revision DESC LIMIT 1",[id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?.unwrap_or_default();
        let raw = contract.to_string();
        if raw == old {
            return Ok(rev);
        }
        if expected != rev {
            return Err("接入版本已变更，请刷新".into());
        }
        tx.execute(
            "INSERT INTO workspace_releases VALUES(?1,?2,?3)",
            params![id, rev + 1, raw],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(rev + 1)
    }
    pub fn member_keys(&self, workspace: &str, member: Option<&str>) -> DbResult<Vec<Value>> {
        list(&self.0.lock().unwrap(),"SELECT id,member,label,created,expires,last_used,suffix,(SELECT count(*) FROM api_requests a WHERE a.key_id=k.id AND a.time>=unixepoch()-604800 AND a.route LIKE '%/chat/completions') AS recent_calls,(SELECT enabled FROM project_members m WHERE m.workspace=k.workspace AND m.member=k.member) AS enabled,CASE WHEN digest IS NULL THEN 'revoked' WHEN expires<=unixepoch() OR (digest LIKE 'invite:%' AND created+86400<=unixepoch()) THEN 'expired' WHEN digest LIKE 'invite:%' THEN 'pending' ELSE 'active' END AS status FROM workspace_keys k WHERE workspace=?1 AND (?2 IS NULL OR member=?2) ORDER BY member,created,id",&[&workspace,&member])
    }
    pub fn issue(&self, workspace: &str, body: Issue) -> Result<Value, String> {
        self.issue_or_invite(workspace, body, false)
    }
    pub fn invite(&self, workspace: &str, body: Issue) -> Result<Value, String> {
        self.issue_or_invite(workspace, body, true)
    }
    fn issue_or_invite(&self, workspace: &str, body: Issue, invite: bool) -> Result<Value, String> {
        let member = body.member.trim();
        let label = if body.label.trim().is_empty() {
            "个人密钥"
        } else {
            body.label.trim()
        };
        if [member, label]
            .iter()
            .any(|v| v.is_empty() || v.len() > 160 || v.chars().any(char::is_control))
        {
            return Err("成员标识和密钥名称须为 1–160 字节".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let key = format!(
            "pw_{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let mut db = self.0.lock().unwrap();
        let tx = db.transaction().map_err(|e| e.to_string())?;
        let stored_digest = if invite {
            format!("invite:{}", digest(&key))
        } else {
            digest(&key)
        };
        let n=tx.execute("INSERT INTO workspace_keys(id,workspace,member,label,digest,expires) SELECT ?1,?2,?3,?4,?5,?6 WHERE (?6 IS NULL OR ?6>unixepoch()) AND EXISTS(SELECT 1 FROM workspace_releases WHERE workspace=?2) AND EXISTS(SELECT 1 FROM project_members WHERE workspace=?2 AND member=?3 AND enabled=1)",params![id,workspace,member,label,stored_digest,body.expires]).map_err(|e|e.to_string())?;
        if n == 0 {
            return Err("请核对接入版本、团队成员及其启用状态和到期时间".into());
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(if invite {
            json!({"id":id,"member":member,"invitation":key})
        } else {
            json!({"id":id,"key":key})
        })
    }
    pub fn claim(
        &self,
        invitation: &str,
        gateway: &str,
        new_digest: &str,
        label: &str,
    ) -> DbResult<bool> {
        if new_digest.len() != 64
            || !new_digest
                .bytes()
                .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v))
        {
            return Ok(false);
        }
        let n=self.0.lock().unwrap().execute(
            "UPDATE OR IGNORE workspace_keys SET digest=?1, label=COALESCE(NULLIF(?4,''),label) WHERE digest=?2 AND created+86400>unixepoch()
             AND (expires IS NULL OR expires>unixepoch())
             AND EXISTS(SELECT 1 FROM project_members m WHERE m.workspace=workspace_keys.workspace AND m.member=workspace_keys.member AND m.enabled=1)
             AND ?3=(SELECT json_extract(contract,'$.gateway') FROM workspace_releases WHERE workspace=workspace_keys.workspace ORDER BY revision DESC LIMIT 1)",
            params![new_digest,format!("invite:{}",digest(invitation)),gateway,label])?;
        Ok(n == 1)
    }
    pub fn revoke_personal(&self, w: &str, key: &str) -> DbResult<usize> {
        self.0.lock().unwrap().execute(
            "UPDATE workspace_keys SET digest=NULL WHERE workspace=?1 AND id=?2",
            params![w, key],
        )
    }
    pub fn identify(&self, key: &str, gateway: &str) -> DbResult<Option<(Identity, i64, Value)>> {
        let db = self.0.lock().unwrap();
        let row=db.query_row("SELECT k.member,k.id,k.workspace,r.revision,r.contract,m.name,t.name,k.label FROM workspace_keys k JOIN project_members m ON m.workspace=k.workspace AND m.member=k.member AND m.enabled=1 JOIN workspace_teams t ON t.id=m.team JOIN workspace_releases r ON r.workspace=k.workspace WHERE k.digest=?1 AND (k.expires IS NULL OR k.expires>unixepoch()) AND r.revision=(SELECT MAX(revision) FROM workspace_releases WHERE workspace=k.workspace) AND json_extract(r.contract,'$.gateway')=?2",params![digest(key),gateway],|r|Ok((Identity{key_name:r.get(7)?,member_name:r.get(5)?,team_name:r.get(6)?,member:r.get(0)?,key_id:r.get(1)?,workspace:r.get(2)?},r.get(3)?,r.get::<_,String>(4)?))).optional()?;
        match row {
            Some((identity, rev, raw)) => {
                db.execute("UPDATE workspace_keys SET last_used=unixepoch() WHERE id=? AND last_used IS NOT unixepoch()",[&identity.key_id])?;
                let contract = serde_json::from_str(&raw).map_err(|e| {
                    rusqlite::Error::FromSqlConversionFailure(
                        4,
                        rusqlite::types::Type::Text,
                        Box::new(e),
                    )
                })?;
                Ok(Some((identity, rev, contract)))
            }
            None => Ok(None),
        }
    }
    pub fn usage_event(&self, e: &UsageEvent) -> DbResult<()> {
        let i = e.identity.as_ref();
        self.0.lock().unwrap().execute("INSERT INTO api_requests(id,workspace,member,key_id,revision,deployment,model,route,status,reason,duration_ms,input_tokens,output_tokens,member_name,team_name,key_name,cached_tokens,ttft_us,decode_us,reasoning_us,content_us,finish_reason) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22)",params![e.id,i.map(|x|&x.workspace),i.map(|x|&x.member),i.map(|x|&x.key_id),e.revision,e.deployment,e.model,e.route,e.status,e.reason,e.duration_ms,e.input,e.output,i.map(|x| &x.member_name),i.map(|x| &x.team_name),i.map(|x| &x.key_name),e.cached,e.ttft_us,e.decode_us,e.reasoning_us,e.content_us,(!e.finishes.is_empty()).then(||e.finishes.iter().cloned().collect::<Vec<_>>().join(", "))])?;
        Ok(())
    }
    pub fn usage(&self, f: &Filters) -> DbResult<Value> {
        let db = self.0.lock().unwrap();
        let now: i64 = db.query_row("SELECT unixepoch()", [], |row| row.get(0))?;
        let since = f.since.unwrap_or(now - 604800);
        let until = f.until.unwrap_or(now);
        let filter="WHERE (?1 IS NULL OR workspace=?1) AND (?2 IS NULL OR member=?2 OR member_name=?2) AND time BETWEEN ?3 AND ?4 AND (?5 IS NULL OR model=?5)";
        let args: [&dyn rusqlite::ToSql; 5] = [&f.workspace, &f.member, &since, &until, &f.model];
        let mut detail_args = args.to_vec();
        detail_args.push(&f.before);
        let rows=list(&db,&format!("SELECT * FROM request_timings {filter} AND (?6 IS NULL OR cursor<?6) ORDER BY cursor DESC LIMIT 100"),&detail_args)?;
        if f.requests_only {
            return Ok(json!({"requests":rows}));
        }
        let summary=list(&db,&format!("WITH ranked AS (SELECT *,row_number() OVER(PARTITION BY workspace,member ORDER BY duration_ms) AS pos,count(*) OVER(PARTITION BY workspace,member) AS n FROM api_requests {filter}) SELECT workspace,member,member_name,team_name,count(*) AS requests,sum(status BETWEEN 200 AND 299) AS successes,max(time) AS last_seen,sum(input_tokens) AS input_tokens,sum(output_tokens) AS output_tokens,count(input_tokens) AS reported_inputs,count(output_tokens) AS reported_outputs,max(CASE WHEN pos=(95*n+99)/100 THEN duration_ms END) AS p95_ms FROM ranked GROUP BY workspace,member ORDER BY requests DESC"),&args)?;
        let mut result = json!({"requests":rows,"members":summary});
        if let Some(group) = f.group_by {
            result["analytics"] =
                crate::usage_analytics::aggregate(&db, filter, &args, since, until, group)?;
        }
        Ok(result)
    }
}

#[cfg(test)]
mod team_tests {
    use super::*;

    #[test]
    fn upgrade_preserves_member_credentials_and_usage() {
        let mut db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch(SCHEMA).unwrap();
        db.execute_batch(
            r#"INSERT INTO workspace_members VALUES('p','employee',1);
            INSERT INTO workspace_releases VALUES('p',1,'{"gateway":"gw"}');
            INSERT INTO api_requests(id,workspace,member,route,status,duration_ms)
            VALUES('req','p','employee','/v1/models',200,1);"#,
        )
        .unwrap();
        db.execute("INSERT INTO workspace_keys(id,workspace,member,label,digest) VALUES('key','p','employee','device',?)",[digest("existing")]).unwrap();
        migrate_teams(&mut db).unwrap();
        migrate_teams(&mut db).unwrap();
        let store = Store(std::sync::Mutex::new(db));
        assert!(store.teams("new").unwrap().is_empty());
        assert_eq!(store.teams("p").unwrap()[0]["members"], 1);
        assert_eq!(
            store.team_members("p", "legacy").unwrap()[0]["name"],
            "employee"
        );
        let (owner, _, _) = store.identify("existing", "gw").unwrap().unwrap();
        assert_eq!(owner.team_name, "原有成员");
        assert_eq!(
            store.usage(&Filters::default()).unwrap()["requests"][0]["member_name"],
            "employee"
        );
    }
}
