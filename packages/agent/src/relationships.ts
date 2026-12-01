// Private cell service, never a model tool. Observations are separate from saved lists/projects.
export type RelationshipStatus = 'pending' | 'connected' | 'invited-by-receipt' | 'none';
export interface RelationshipObservation {origin:string;account:string;target:string;status:RelationshipStatus;at:string;evidence:{kind:'profile'|'list'|'receipt';url:string;snapshotId:string}}
export interface RelationshipAccess {
 observe(value:RelationshipObservation):unknown;
 get(origin:string,account:string,target:string):{status:RelationshipStatus;at:string}|null;
 list(origin:string,account:string):{target:string;status:RelationshipStatus;at:string}[];
}
export function rowRelationship(details:readonly string[]):'pending'|'connected'|null {
 const pending=details.some(x=>/^(?:invitation pending|pending)$/i.test(x.trim()));
 const connected=details.some(x=>/^(?:connected|1st(?: degree connection)?)$/i.test(x.trim()));
 return pending===connected?null:pending?'pending':'connected';
}
