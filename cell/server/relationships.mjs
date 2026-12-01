// Private relationship facts in the cell's existing Contacts database; never list membership.
export function canonicalRelationTarget(raw) {
 const u=new URL(raw);if(!/^https?:$/.test(u.protocol)||u.username||u.password)throw Error('invalid relationship address');u.hash='';u.search='';u.pathname=u.pathname.replace(/\/+$/,'')||'/';return u.href;
}
export function verifiedSendEvent(event){const r=event?.receipt;return r?.state==='done'&&(r.settledBy==='customer'||typeof r.attemptId==='string'&&event.proof?.attemptId===r.attemptId);}
export class Relationships {
 constructor(store){this.store=store;store.db.exec(`CREATE TABLE IF NOT EXISTS relationship(origin TEXT NOT NULL,account TEXT NOT NULL,target TEXT NOT NULL,status TEXT NOT NULL,at TEXT NOT NULL,evidence TEXT NOT NULL,PRIMARY KEY(origin,account,target));`);}
 observe(input){
  const {origin,account,status,at,evidence}=input??{};const target=canonicalRelationTarget(input?.target);
  if(new URL(origin).origin!==origin||new URL(target).origin!==origin||typeof account!=='string'||!account.trim()||account.length>500||!['pending','connected','invited-by-receipt','none'].includes(status)||!Number.isFinite(Date.parse(at)))throw Error('invalid relationship observation');
  if(!evidence||!['profile','list','receipt'].includes(evidence.kind)||typeof evidence.url!=='string'||new URL(evidence.url).origin!==origin||typeof evidence.snapshotId!=='string'||!evidence.snapshotId||evidence.snapshotId.length>200||status==='invited-by-receipt'&&evidence.kind!=='receipt'||status==='none'&&evidence.kind!=='profile')throw Error('relationship evidence is required');
  this.store.db.prepare(`INSERT INTO relationship VALUES(?,?,?,?,?,?) ON CONFLICT(origin,account,target) DO UPDATE SET status=excluded.status,at=excluded.at,evidence=excluded.evidence WHERE excluded.at>relationship.at AND NOT (relationship.status='invited-by-receipt' AND excluded.status='none')`).run(origin,account,target,status,new Date(at).toISOString(),JSON.stringify({kind:evidence.kind,url:evidence.url,snapshotId:evidence.snapshotId}));return this.get(origin,account,target);
 }
 get(origin,account,target){return this.store.db.prepare('SELECT * FROM relationship WHERE origin=? AND account=? AND target=?').get(origin,account,canonicalRelationTarget(target))??null;}
 list(origin,account){return this.store.db.prepare('SELECT * FROM relationship WHERE origin=? AND account=? ORDER BY target LIMIT 10000').all(origin,account);}
}
