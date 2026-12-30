import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

test("assignment enforces permissions, resets state and atomically records changes",()=>{
  const db=new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE users(id INTEGER,display_name TEXT,role TEXT,active INTEGER,assignable INTEGER);
      CREATE TABLE inquiries(id INTEGER,created_by INTEGER,status TEXT,owner_id INTEGER,assigned_at TEXT,accepted_at TEXT,accept_method TEXT,next_follow_up_at TEXT,reminder_overdue_at TEXT,updated_at TEXT);
      CREATE TABLE email_send_events(inquiry_id INTEGER,status TEXT);
      CREATE TABLE email_repeat_events(inquiry_id INTEGER,status TEXT);
      CREATE TABLE logs(details TEXT);
      INSERT INTO users VALUES(5,'Jane','SALES',1,1),(6,'Observer','SALES',1,0);
      INSERT INTO inquiries VALUES(123,2,'CONTACTING',7,'old','old','邮件','old','old','old');`);
    let failAudit=false;
    const dep={db,row:(sql,...args)=>db.prepare(sql).get(...args),audit:(...args)=>{
      if(failAudit)throw Error('audit failed');db.prepare('INSERT INTO logs VALUES(?)').run(JSON.stringify(args[5]));
    }};
    const mod={exports:{}};
    const code=ts.transpileModule(readFileSync(new URL('../lib/assign-inquiry.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
    new Function('require','module','exports',code)(()=>dep,mod,mod.exports);
    const assign=mod.exports.assignExistingInquiry;
    const leader={id:1,role:'LEADER'},intake={id:2,role:'INTAKE'};
    for(const [s,id,owner,pool,status] of [[{id:7,role:'SALES'},123,5,false,403],[leader,999,5,false,404],[{id:3,role:'INTAKE'},123,5,false,403],[leader,123,6,false,400]]){
      assert.throws(()=>assign(s,id,owner,pool),e=>e.status===status);
    }
    assert.deepEqual(assign(intake,123,5,false),{id:123,status:'NEW',ownerId:5,ownerName:'Jane'});
    const saved=db.prepare('SELECT * FROM inquiries').get();
    assert.equal(saved.accepted_at,null);assert.equal(saved.next_follow_up_at,null);
    assert.deepEqual(JSON.parse(db.prepare('SELECT details FROM logs').get().details).before,{status:'CONTACTING',owner_id:7});
    db.exec("INSERT INTO email_repeat_events VALUES(123,'UNKNOWN')");
    assert.throws(()=>assign(leader,123,null,true),e=>e.status===400);
    db.exec('DELETE FROM email_repeat_events');
    failAudit=true;assert.throws(()=>assign(leader,123,null,true),/audit failed/);
    assert.equal(db.prepare('SELECT status FROM inquiries').get().status,'NEW');failAudit=false;
    assert.deepEqual(assign(leader,123,null,true),{id:123,status:'PUBLIC_POOL',ownerId:0,ownerName:''});
    assert.equal(db.prepare('SELECT assigned_at FROM inquiries').get().assigned_at,null);
    db.exec("UPDATE inquiries SET status='REPORTED'");
    assert.throws(()=>assign(intake,123,5,false),e=>e.status===403);
    assert.equal(assign(leader,123,5,false).status,'NEW');
  }finally{db.close();}
});
