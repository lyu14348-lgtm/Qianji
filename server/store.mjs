import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export const STORE_SCHEMA_VERSION = 18;

export function openStore(dir) {
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(dir, "files"), { recursive: true });
  const db = new DatabaseSync(join(dir, "three-body.sqlite"));
  db.exec(
    `CREATE TABLE IF NOT EXISTS registration_tickets(token_hash TEXT PRIMARY KEY,email TEXT NOT NULL,expires INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0);`,
  );
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS schema_version(version INTEGER PRIMARY KEY);
    INSERT OR IGNORE INTO schema_version VALUES(1);
    CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE,password TEXT NOT NULL,role TEXT NOT NULL,created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS agents(id TEXT PRIMARY KEY,name TEXT NOT NULL,provider TEXT NOT NULL,role TEXT NOT NULL);
    INSERT OR IGNORE INTO agents VALUES('agent-codex','Codex','codex','');
    INSERT OR IGNORE INTO agents VALUES('agent-antigravity','Antigravity','antigravity','');
    INSERT OR IGNORE INTO agents VALUES('agent-qoder','Qoder','qoder','');
    CREATE TABLE IF NOT EXISTS channels(id TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS channel_members(channel_id TEXT NOT NULL REFERENCES channels(id),member_id TEXT NOT NULL,PRIMARY KEY(channel_id,member_id));
    CREATE TABLE IF NOT EXISTS messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,channel_id TEXT NOT NULL REFERENCES channels(id),sender_id TEXT NOT NULL REFERENCES users(id),body TEXT NOT NULL,mentions TEXT NOT NULL,attachments TEXT NOT NULL,request_id TEXT NOT NULL,fingerprint TEXT NOT NULL,created TEXT NOT NULL,UNIQUE(sender_id,channel_id,request_id));
    CREATE TABLE IF NOT EXISTS deliveries(message_id TEXT NOT NULL REFERENCES messages(id),member_id TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(message_id,member_id));
    CREATE TABLE IF NOT EXISTS notifications(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),message_id TEXT NOT NULL REFERENCES messages(id),is_read INTEGER NOT NULL DEFAULT 0,created TEXT NOT NULL,UNIQUE(user_id,message_id));
    CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,channel_id TEXT NOT NULL REFERENCES channels(id),uploader_id TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,size INTEGER NOT NULL,sha256 TEXT NOT NULL,created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS preferences(user_id TEXT PRIMARY KEY REFERENCES users(id),value TEXT NOT NULL,version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS invites(token TEXT PRIMARY KEY,channels TEXT NOT NULL,expires INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL,entity_id TEXT NOT NULL,created TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS messages_channel_seq ON messages(channel_id,seq);
    CREATE INDEX IF NOT EXISTS notifications_recipient ON notifications(user_id,created);`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS device_pairings(code_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,platform TEXT NOT NULL,release TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,epoch INTEGER NOT NULL DEFAULT 1,revoked INTEGER NOT NULL DEFAULT 0,last_seen INTEGER NOT NULL,capabilities TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY,device_id TEXT NOT NULL REFERENCES devices(id),channel_id TEXT NOT NULL REFERENCES channels(id),name TEXT NOT NULL,path TEXT NOT NULL,created TEXT NOT NULL,UNIQUE(device_id,channel_id,path));
    CREATE TABLE IF NOT EXISTS provider_snapshots(device_id TEXT NOT NULL REFERENCES devices(id),provider TEXT NOT NULL,value TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(device_id,provider));
    CREATE TABLE IF NOT EXISTS agent_preferences(user_id TEXT NOT NULL REFERENCES users(id),agent_id TEXT NOT NULL REFERENCES agents(id),model TEXT,mode TEXT NOT NULL DEFAULT 'auto',version INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user_id,agent_id));
    CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,channel_id TEXT NOT NULL REFERENCES channels(id),creator_id TEXT NOT NULL REFERENCES users(id),title TEXT NOT NULL,goal TEXT NOT NULL,agent_id TEXT NOT NULL REFERENCES agents(id),state TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,request_id TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,result TEXT,UNIQUE(creator_id,channel_id,request_id));
    CREATE TABLE IF NOT EXISTS task_dependencies(task_id TEXT NOT NULL REFERENCES tasks(id),depends_on TEXT NOT NULL REFERENCES tasks(id),PRIMARY KEY(task_id,depends_on));
    CREATE TABLE IF NOT EXISTS task_runs(id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),device_id TEXT NOT NULL REFERENCES devices(id),workspace_id TEXT NOT NULL REFERENCES workspaces(id),agent_id TEXT NOT NULL REFERENCES agents(id),state TEXT NOT NULL,fence INTEGER NOT NULL,lease_until INTEGER NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,UNIQUE(task_id,fence));
    CREATE TABLE IF NOT EXISTS task_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,task_id TEXT NOT NULL REFERENCES tasks(id),actor_id TEXT NOT NULL,kind TEXT NOT NULL,details TEXT NOT NULL,created INTEGER NOT NULL);
    INSERT OR IGNORE INTO schema_version VALUES(2);
  `);
  db.exec(`CREATE TABLE IF NOT EXISTS actors(id TEXT PRIMARY KEY,kind TEXT NOT NULL);
    INSERT OR IGNORE INTO actors SELECT id,'human' FROM users;
    INSERT OR IGNORE INTO actors SELECT id,'agent' FROM agents;
    INSERT OR IGNORE INTO actors VALUES('system','system');
    CREATE TRIGGER IF NOT EXISTS user_actor_insert AFTER INSERT ON users BEGIN INSERT INTO actors(id,kind) VALUES(new.id,'human'); END;
    CREATE TRIGGER IF NOT EXISTS agent_actor_insert AFTER INSERT ON agents BEGIN INSERT INTO actors(id,kind) VALUES(new.id,'agent'); END;`);
  if (!db.prepare("SELECT 1 FROM schema_version WHERE version=3").get()) {
    db.exec("PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE;");
    try {
      db.exec(`CREATE TABLE messages_next(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,channel_id TEXT NOT NULL REFERENCES channels(id),sender_id TEXT NOT NULL REFERENCES actors(id),body TEXT NOT NULL,mentions TEXT NOT NULL,attachments TEXT NOT NULL,request_id TEXT NOT NULL,fingerprint TEXT NOT NULL,created TEXT NOT NULL,UNIQUE(sender_id,channel_id,request_id));
      INSERT INTO messages_next SELECT * FROM messages;
      DROP TABLE messages;
      ALTER TABLE messages_next RENAME TO messages;
      CREATE INDEX messages_channel_seq ON messages(channel_id,seq);
      INSERT INTO schema_version VALUES(3); COMMIT;`);
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    } finally {
      db.exec("PRAGMA foreign_keys=ON");
    }
    if (db.prepare("PRAGMA foreign_key_check").all().length)
      throw new Error("Message actor migration failed foreign-key validation");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS execution_grants(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id) UNIQUE,owner_id TEXT NOT NULL REFERENCES users(id),policy TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 0,version INTEGER NOT NULL DEFAULT 1,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS isolation_reports(workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),device_id TEXT NOT NULL REFERENCES devices(id),value TEXT NOT NULL,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS run_bindings(run_id TEXT PRIMARY KEY REFERENCES task_runs(id),account_ref TEXT NOT NULL,model TEXT NOT NULL,provider TEXT NOT NULL,policy_version INTEGER NOT NULL,device_epoch INTEGER NOT NULL,context_seq INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS run_receipts(run_id TEXT NOT NULL REFERENCES task_runs(id),event_id TEXT NOT NULL,fingerprint TEXT NOT NULL,response TEXT NOT NULL,PRIMARY KEY(run_id,event_id));
    CREATE TABLE IF NOT EXISTS task_blockers(task_id TEXT PRIMARY KEY REFERENCES tasks(id),code TEXT NOT NULL,message TEXT NOT NULL,updated INTEGER NOT NULL);
    INSERT OR IGNORE INTO schema_version VALUES(4);`);
  const upgradeCatalog = !db
    .prepare("SELECT 1 FROM schema_version WHERE version=5")
    .get();
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_profiles(user_id TEXT PRIMARY KEY REFERENCES users(id),display_name TEXT,email TEXT UNIQUE,email_verified INTEGER NOT NULL DEFAULT 0,avatar_id TEXT,language TEXT NOT NULL DEFAULT 'zh-CN',version INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS avatar_images(id TEXT PRIMARY KEY,actor_id TEXT NOT NULL REFERENCES actors(id),mime TEXT NOT NULL,bytes BLOB NOT NULL,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS email_challenges(id TEXT PRIMARY KEY,email TEXT NOT NULL,purpose TEXT NOT NULL,user_id TEXT,code_hash TEXT NOT NULL,expires INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,used INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_catalog(agent_id TEXT PRIMARY KEY REFERENCES agents(id),owner_id TEXT NOT NULL REFERENCES users(id),adapter TEXT NOT NULL,command_name TEXT NOT NULL,avatar_source TEXT,enabled INTEGER NOT NULL DEFAULT 1,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS channel_settings(channel_id TEXT PRIMARY KEY REFERENCES channels(id),owner_id TEXT REFERENCES users(id),dissolved INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS agent_logo_origins(agent_id TEXT PRIMARY KEY REFERENCES agents(id),origin TEXT NOT NULL);
    INSERT OR IGNORE INTO channel_settings SELECT c.id,(SELECT u.id FROM users u JOIN channel_members m ON m.member_id=u.id WHERE m.channel_id=c.id ORDER BY CASE u.role WHEN 'owner' THEN 0 ELSE 1 END,u.created LIMIT 1),0 FROM channels c;
    CREATE TABLE IF NOT EXISTS channel_views(user_id TEXT NOT NULL REFERENCES users(id),channel_id TEXT NOT NULL REFERENCES channels(id),cleared_through INTEGER NOT NULL DEFAULT 0,hidden INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user_id,channel_id));
    CREATE TABLE IF NOT EXISTS channel_roles(channel_id TEXT NOT NULL REFERENCES channels(id),agent_id TEXT NOT NULL REFERENCES agents(id),role TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(channel_id,agent_id));
    CREATE TABLE IF NOT EXISTS client_devices(id TEXT NOT NULL,user_id TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,platform TEXT NOT NULL,kind TEXT NOT NULL,client_version TEXT NOT NULL,last_seen INTEGER NOT NULL,PRIMARY KEY(id,user_id));
    CREATE TABLE IF NOT EXISTS memories(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),channel_id TEXT REFERENCES channels(id),title TEXT NOT NULL,content TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,deleted INTEGER NOT NULL DEFAULT 0,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS memory_provenance(memory_id TEXT PRIMARY KEY REFERENCES memories(id),actor_id TEXT NOT NULL REFERENCES actors(id),run_id TEXT NOT NULL REFERENCES task_runs(id),source_seqs TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS memories_by_owner ON memories(user_id,updated);
    CREATE INDEX IF NOT EXISTS memories_by_channel ON memories(channel_id,deleted,updated);
    CREATE INDEX IF NOT EXISTS email_challenges_lookup ON email_challenges(email,purpose,user_id,created);
    INSERT OR IGNORE INTO schema_version VALUES(5);`);
  if (upgradeCatalog) {
    db.prepare(
      "UPDATE agents SET name='Antigravity' WHERE id='agent-antigravity' AND name='反重力'",
    ).run();
    db.prepare(
      "UPDATE agents SET role='' WHERE (id='agent-codex' AND role='后端开发') OR (id='agent-antigravity' AND role='前端设计') OR (id='agent-qoder' AND role='开发协作')",
    ).run();
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS automation_policies(channel_id TEXT PRIMARY KEY REFERENCES channels(id),owner_id TEXT NOT NULL REFERENCES users(id),version INTEGER NOT NULL,enabled INTEGER NOT NULL,value TEXT NOT NULL,started INTEGER NOT NULL,processed_seq INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS project_plans(id TEXT PRIMARY KEY,channel_id TEXT NOT NULL REFERENCES channels(id),proposer_id TEXT NOT NULL REFERENCES actors(id),run_id TEXT REFERENCES task_runs(id),policy_version INTEGER NOT NULL,payload TEXT NOT NULL,state TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,created INTEGER NOT NULL,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS collaboration_jobs(task_id TEXT PRIMARY KEY REFERENCES tasks(id),channel_id TEXT NOT NULL REFERENCES channels(id),policy_version INTEGER NOT NULL,purpose TEXT NOT NULL,round INTEGER NOT NULL,source_message_id TEXT REFERENCES messages(id),plan_id TEXT REFERENCES project_plans(id),node_key TEXT);
    CREATE TABLE IF NOT EXISTS collaboration_runs(run_id TEXT PRIMARY KEY REFERENCES task_runs(id),channel_id TEXT NOT NULL REFERENCES channels(id),policy_version INTEGER NOT NULL,state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS message_origins(message_id TEXT PRIMARY KEY REFERENCES messages(id),run_id TEXT NOT NULL REFERENCES task_runs(id));
    CREATE INDEX IF NOT EXISTS collaboration_jobs_scope ON collaboration_jobs(channel_id,policy_version);
    CREATE INDEX IF NOT EXISTS collaboration_runs_scope ON collaboration_runs(channel_id,policy_version,state);
    CREATE UNIQUE INDEX IF NOT EXISTS collaboration_message_target ON collaboration_jobs(source_message_id,task_id);
    INSERT OR IGNORE INTO schema_version VALUES(6);`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS run_claims(run_id TEXT PRIMARY KEY REFERENCES task_runs(id),claim_id TEXT NOT NULL,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS task_locations(task_id TEXT PRIMARY KEY REFERENCES tasks(id),device_id TEXT NOT NULL REFERENCES devices(id),workspace_id TEXT NOT NULL REFERENCES workspaces(id),account_ref TEXT NOT NULL,agent_id TEXT NOT NULL REFERENCES agents(id));
    INSERT OR IGNORE INTO schema_version VALUES(7);`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS help_requests(id TEXT PRIMARY KEY,channel_id TEXT NOT NULL REFERENCES channels(id),task_id TEXT NOT NULL REFERENCES tasks(id),source_run_id TEXT NOT NULL REFERENCES task_runs(id),requester_id TEXT NOT NULL REFERENCES agents(id),policy_version INTEGER NOT NULL,question TEXT NOT NULL,checkpoint TEXT NOT NULL,acceptance TEXT NOT NULL,source_seqs TEXT NOT NULL,targets TEXT NOT NULL,state TEXT NOT NULL,phase TEXT NOT NULL,stage INTEGER NOT NULL DEFAULT 0,next_model INTEGER,version INTEGER NOT NULL DEFAULT 1,created INTEGER NOT NULL,updated INTEGER NOT NULL,deadline INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS help_jobs(task_id TEXT PRIMARY KEY REFERENCES tasks(id),help_id TEXT NOT NULL REFERENCES help_requests(id),stage INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS help_messages(message_id TEXT PRIMARY KEY REFERENCES messages(id),help_id TEXT NOT NULL REFERENCES help_requests(id));
    CREATE TABLE IF NOT EXISTS task_model_levels(task_id TEXT PRIMARY KEY REFERENCES tasks(id),level INTEGER NOT NULL,reason TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS help_active_task ON help_requests(task_id) WHERE state IN ('awaiting_stop','consulting','reviewing','human');
    CREATE INDEX IF NOT EXISTS help_channel_state ON help_requests(channel_id,state);
    INSERT OR IGNORE INTO schema_version VALUES(8);`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS public_accounts(user_id TEXT PRIMARY KEY REFERENCES users(id),handle TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS friendships(user_a TEXT NOT NULL REFERENCES users(id),user_b TEXT NOT NULL REFERENCES users(id),created INTEGER NOT NULL,PRIMARY KEY(user_a,user_b),CHECK(user_a<user_b));
    CREATE TABLE IF NOT EXISTS friend_requests(id TEXT PRIMARY KEY,sender_id TEXT NOT NULL REFERENCES users(id),recipient_id TEXT NOT NULL REFERENCES users(id),state TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS friend_pending_pair ON friend_requests(MIN(sender_id,recipient_id),MAX(sender_id,recipient_id)) WHERE state='pending';
    CREATE TABLE IF NOT EXISTS friend_codes(user_id TEXT PRIMARY KEY REFERENCES users(id),token_hash TEXT NOT NULL UNIQUE,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS contact_profile_views(viewer_id TEXT NOT NULL REFERENCES users(id),target_id TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL,PRIMARY KEY(viewer_id,target_id));
    CREATE TABLE IF NOT EXISTS command_grants(workspace_id TEXT NOT NULL REFERENCES workspaces(id),member_id TEXT NOT NULL REFERENCES users(id),enabled INTEGER NOT NULL,version INTEGER NOT NULL,granted_by TEXT NOT NULL REFERENCES users(id),updated INTEGER NOT NULL,PRIMARY KEY(workspace_id,member_id));
    CREATE TABLE IF NOT EXISTS task_authorities(task_id TEXT PRIMARY KEY REFERENCES tasks(id),human_id TEXT NOT NULL REFERENCES users(id),access_mode TEXT NOT NULL,source_message_id TEXT REFERENCES messages(id));
    CREATE TABLE IF NOT EXISTS run_authorities(run_id TEXT PRIMARY KEY REFERENCES task_runs(id),human_id TEXT NOT NULL REFERENCES users(id),access_mode TEXT NOT NULL,command_version INTEGER NOT NULL);
    INSERT OR IGNORE INTO schema_version VALUES(9);`);
  db.exec(`CREATE TABLE IF NOT EXISTS task_adoptions(id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),actor_id TEXT NOT NULL REFERENCES users(id),from_policy_version INTEGER NOT NULL,to_policy_version INTEGER NOT NULL,from_task_version INTEGER NOT NULL,goal TEXT NOT NULL,checkpoint TEXT NOT NULL,reason TEXT NOT NULL,previous_goal TEXT NOT NULL,fingerprint TEXT NOT NULL,created INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS task_adoptions_history ON task_adoptions(task_id,created);
    INSERT OR IGNORE INTO schema_version VALUES(10);`);
  db.exec(`CREATE TABLE IF NOT EXISTS verification_profiles(workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),device_id TEXT NOT NULL REFERENCES devices(id),version INTEGER NOT NULL,profile_hash TEXT NOT NULL,metadata TEXT NOT NULL,enabled INTEGER NOT NULL,auto_accept INTEGER NOT NULL,owner_id TEXT NOT NULL REFERENCES users(id),updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS run_verifications(run_id TEXT PRIMARY KEY REFERENCES task_runs(id),task_id TEXT NOT NULL REFERENCES tasks(id),workspace_id TEXT NOT NULL REFERENCES workspaces(id),verification_id TEXT NOT NULL UNIQUE,policy_version INTEGER NOT NULL,profile_hash TEXT NOT NULL,metadata TEXT NOT NULL,auto_accept INTEGER NOT NULL,revision INTEGER NOT NULL,state TEXT NOT NULL,started INTEGER NOT NULL,receipt TEXT,created INTEGER NOT NULL,updated INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS verification_task_history ON run_verifications(task_id,updated);
    INSERT OR IGNORE INTO schema_version VALUES(11);`);
  db.exec(`CREATE TABLE IF NOT EXISTS backup_policy(id INTEGER PRIMARY KEY CHECK(id=1),owner_id TEXT NOT NULL REFERENCES users(id),version INTEGER NOT NULL,enabled INTEGER NOT NULL,family_device_id TEXT REFERENCES devices(id),cloud_enabled INTEGER NOT NULL DEFAULT 0,cloud_extra_cost_allowed INTEGER NOT NULL DEFAULT 0,cloud_scope TEXT NOT NULL DEFAULT '',next_due INTEGER NOT NULL DEFAULT 0,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS backup_jobs(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id),created INTEGER NOT NULL,state TEXT NOT NULL,artifact TEXT,sha256 TEXT,bytes INTEGER NOT NULL DEFAULT 0,key_id TEXT,manifest_hash TEXT,source_bytes INTEGER NOT NULL DEFAULT 0,file_count INTEGER NOT NULL DEFAULT 0,error TEXT,confirmed INTEGER NOT NULL DEFAULT 0,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS backup_deliveries(job_id TEXT NOT NULL REFERENCES backup_jobs(id),target TEXT NOT NULL,device_id TEXT,device_epoch INTEGER,policy_version INTEGER NOT NULL,state TEXT NOT NULL,lease_id TEXT,lease_until INTEGER NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,verified INTEGER NOT NULL DEFAULT 0,error TEXT,target_scope TEXT NOT NULL DEFAULT '',updated INTEGER NOT NULL,PRIMARY KEY(job_id,target));
    CREATE TABLE IF NOT EXISTS backup_notices(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id),job_id TEXT,code TEXT NOT NULL,created INTEGER NOT NULL,is_read INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS backup_jobs_created ON backup_jobs(created);
    INSERT OR IGNORE INTO schema_version VALUES(12);`);
  db.exec(`CREATE TABLE IF NOT EXISTS message_reads(message_id TEXT NOT NULL REFERENCES messages(id),member_id TEXT NOT NULL,read_at INTEGER,PRIMARY KEY(message_id,member_id));
    CREATE INDEX IF NOT EXISTS message_reads_member ON message_reads(member_id,message_id);
    CREATE TABLE IF NOT EXISTS discussion_jobs(id TEXT PRIMARY KEY,message_id TEXT NOT NULL REFERENCES messages(id),channel_id TEXT NOT NULL REFERENCES channels(id),agent_id TEXT NOT NULL REFERENCES agents(id),owner_id TEXT NOT NULL REFERENCES users(id),state TEXT NOT NULL,installation_id TEXT,lease_id TEXT,lease_until INTEGER NOT NULL DEFAULT 0,context_ids TEXT NOT NULL DEFAULT '[]',created INTEGER NOT NULL,updated INTEGER NOT NULL,UNIQUE(message_id,agent_id));
    CREATE INDEX IF NOT EXISTS discussion_owner_state ON discussion_jobs(owner_id,state,created);
    INSERT OR IGNORE INTO schema_version VALUES(13);`);
  db.exec(`CREATE TABLE IF NOT EXISTS desktop_workspaces(workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),installation_id TEXT NOT NULL,local_id TEXT NOT NULL,owner_id TEXT NOT NULL REFERENCES users(id),active INTEGER NOT NULL DEFAULT 1,UNIQUE(installation_id,local_id));
    CREATE TABLE IF NOT EXISTS agent_access(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),agent_id TEXT NOT NULL REFERENCES agents(id),rights TEXT NOT NULL,state TEXT NOT NULL,version INTEGER NOT NULL,updated INTEGER NOT NULL,UNIQUE(workspace_id,agent_id));
    CREATE TABLE IF NOT EXISTS computer_bindings(job_id TEXT PRIMARY KEY REFERENCES discussion_jobs(id),grant_id TEXT NOT NULL REFERENCES agent_access(id),grant_version INTEGER NOT NULL,requester_id TEXT NOT NULL REFERENCES users(id));
    CREATE TABLE IF NOT EXISTS computer_operations(id TEXT PRIMARY KEY,job_id TEXT NOT NULL REFERENCES discussion_jobs(id),grant_id TEXT NOT NULL REFERENCES agent_access(id),grant_version INTEGER NOT NULL,kind TEXT NOT NULL,summary TEXT NOT NULL,digest TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,updated INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS computer_operations_grant_state ON computer_operations(grant_id,state);
    CREATE TABLE IF NOT EXISTS computer_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,workspace_id TEXT NOT NULL REFERENCES workspaces(id),agent_id TEXT,job_id TEXT,kind TEXT NOT NULL,summary TEXT NOT NULL,created INTEGER NOT NULL);
    INSERT OR IGNORE INTO schema_version VALUES(14);`);
  db.exec(`CREATE TABLE IF NOT EXISTS notice_reads(user_id TEXT NOT NULL REFERENCES users(id),notice_key TEXT NOT NULL,read_at INTEGER NOT NULL,PRIMARY KEY(user_id,notice_key));
    CREATE TABLE IF NOT EXISTS discussion_lineage(message_id TEXT PRIMARY KEY REFERENCES messages(id),root_id TEXT NOT NULL REFERENCES messages(id),depth INTEGER NOT NULL);
    INSERT OR IGNORE INTO schema_version VALUES(15);`);
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_seen(user_id TEXT NOT NULL REFERENCES users(id),channel_id TEXT NOT NULL REFERENCES channels(id),seen_through INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user_id,channel_id));
    INSERT OR IGNORE INTO schema_version VALUES(16);`);
  db.exec(`CREATE TABLE IF NOT EXISTS computer_command_versions(
      job_id TEXT PRIMARY KEY REFERENCES computer_bindings(job_id) ON DELETE CASCADE,
      version INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO schema_version VALUES(17);`);
  db.exec(`CREATE TABLE IF NOT EXISTS chat_approval_modes(
      channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      grant_id TEXT NOT NULL REFERENCES agent_access(id) ON DELETE CASCADE,
      grant_version INTEGER NOT NULL, version INTEGER NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      after_seq INTEGER NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(channel_id,grant_id));
    CREATE TABLE IF NOT EXISTS automatic_operations(
      operation_id TEXT PRIMARY KEY REFERENCES computer_operations(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS harmony_push_devices(
      token_hash TEXT PRIMARY KEY, sealed_token TEXT NOT NULL, installation_id TEXT NOT NULL,
      user_id TEXT NOT NULL, session_hash TEXT NOT NULL REFERENCES sessions(token) ON DELETE CASCADE,
      updated INTEGER NOT NULL, UNIQUE(installation_id,user_id),
      FOREIGN KEY(installation_id,user_id) REFERENCES client_devices(id,user_id) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS harmony_push_session ON harmony_push_devices(session_hash);
    CREATE TABLE IF NOT EXISTS harmony_push_queue(
      token_hash TEXT NOT NULL REFERENCES harmony_push_devices(token_hash) ON DELETE CASCADE,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE, created INTEGER NOT NULL,
      due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(token_hash,message_id));
    CREATE INDEX IF NOT EXISTS harmony_push_due ON harmony_push_queue(due);
    INSERT OR IGNORE INTO schema_version VALUES(18);`);
  return {
    db,
    transaction(fn) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const v = fn();
        db.exec("COMMIT");
        return v;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
