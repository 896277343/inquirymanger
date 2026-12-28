import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";

function load(file, dependencies) {
  const module = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  }).outputText;
  new Function("require", "module", "exports", code)(name => dependencies[name], module, module.exports);
  return module.exports;
}

test("recommendations preserve ownership match, eligibility, heartbeat and missing-data semantics", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE users(id INTEGER,username TEXT,display_name TEXT,role TEXT,active INTEGER,assignable INTEGER,level TEXT,last_client_seen_at TEXT);
      CREATE TABLE client_mailboxes(user_id INTEGER,email TEXT);
      CREATE TABLE customers(id INTEGER,primary_email TEXT);
      CREATE TABLE inquiries(id INTEGER,customer_id INTEGER,owner_id INTEGER,status TEXT,inquiry_no TEXT,created_at TEXT,accepted_at TEXT,reminder_overdue_at TEXT,next_follow_up_at TEXT);
      CREATE TABLE audit_logs(user_id INTEGER,entity_id INTEGER,entity_type TEXT,action TEXT,details TEXT,created_at TEXT);
      CREATE TABLE client_mail_events(user_id INTEGER,inquiry_id INTEGER,direction TEXT,occurred_at TEXT,created_at TEXT,classification TEXT);
      CREATE TABLE email_send_events(user_id INTEGER,inquiry_id INTEGER,status TEXT,completed_at TEXT);
      CREATE TABLE email_repeat_events(user_id INTEGER,inquiry_id INTEGER,status TEXT,completed_at TEXT);
      INSERT INTO users VALUES(1,'one','One','SALES',1,1,'NEW',datetime('now','localtime')),
        (2,'two','Two','SALES',1,1,'SENIOR',datetime('now','localtime','-21 minutes')),
        (3,'three','Three','SALES',1,1,'SENIOR',datetime('now','localtime','-5 minutes')),
        (4,'observer','Observer','SALES',1,0,'SENIOR',datetime('now','localtime'));
      INSERT INTO customers VALUES(1,'buyer@factory.com'),(2,'other@factory.com'),(3,'a@gmail.com');
      INSERT INTO inquiries VALUES(11,1,1,'NEW','EXACT',datetime('now','localtime','-2 days'),NULL,NULL,NULL),
        (12,2,2,'CONTACTING','DOMAIN',datetime('now','localtime','-1 day'),datetime('now','localtime'),NULL,NULL),
        (13,3,2,'CONTACTING','FREE',datetime('now','localtime'),datetime('now','localtime'),NULL,NULL);
      INSERT INTO client_mail_events VALUES
        (1,11,'OUTBOUND',datetime('now','localtime','-3 hours'),datetime('now','localtime'),'LIVE'),
        (1,11,'INBOUND',datetime('now','localtime','-2 hours'),datetime('now','localtime'),'LIVE'),
        (1,11,'OUTBOUND',datetime('now','localtime','-1 hour'),datetime('now','localtime'),'STAGE_ADVANCED');
    `);
    const score=load("../lib/sales-recommendation-score.ts",{});
    const {salesRecommendations}=load("../lib/sales-recommendations.ts",{
      "./db":{row:(sql,...args)=>db.prepare(sql).get(...args),rows:(sql,...args)=>db.prepare(sql).all(...args)},
      "./sales-recommendation-score":score
    });
    const result=salesRecommendations("ORGANIC","buyer@factory.com");
    assert.equal(result.matchedOwnerId,1);
    assert.equal(result.matchedBy,"email");
    assert.deepEqual(result.items.map(x=>x.id),[1,3,2]);
    assert.equal(result.items[0].eligible,false);
    assert.equal(result.items[0].avgResponseMinutes,60);
    assert.equal(result.items[0].replyRate,100);
    assert.equal(result.items[1].replyRate,null);
    assert.equal(result.items[2].online,false);
    assert.equal(salesRecommendations("","new@factory.com").matchedBy,"domain");
    assert.equal(salesRecommendations("","new@gmail.com").matchedOwnerId,0);
    assert.equal(salesRecommendations("","").items.length,3);
  } finally { db.close(); }
});
