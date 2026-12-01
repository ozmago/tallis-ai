// One proxy writer per cell. Reserve durably before upstream; unknown outcomes still consume the ceiling.
import { openSync, closeSync, readFileSync, writeFileSync, fstatSync, lstatSync, fsyncSync, renameSync, unlinkSync, constants } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
const unavailable=()=>Object.assign(new Error('Search is unavailable. Try again later.'),{status:503});
const dayOf=now=>new Date(now).toISOString().slice(0,10);
const count=value=>Number.isSafeInteger(value)&&value>=0;
export class SearchBudget {
  constructor({dir,limit,now=Date.now}){this.dir=dir;this.limit=limit;this.now=now;this.path=join(dir,'search.json');}
  read(){
    try{
      const folder=lstatSync(this.dir);
      if(!folder.isDirectory()||folder.uid!==process.getuid()||(folder.mode&0o022)!==0)throw unavailable();
      let fd;try{fd=openSync(this.path,constants.O_RDONLY|constants.O_NOFOLLOW);}catch(error){if(error.code==='ENOENT')return null;throw error;}
      try{
        const stat=fstatSync(fd);if(!stat.isFile()||stat.uid!==process.getuid()||stat.size>8192||(stat.mode&0o022)!==0)throw unavailable();
        const value=JSON.parse(readFileSync(fd,'utf8'));
        if(!value||!/^\d{4}-\d{2}-\d{2}$/.test(value.day)||dayOf(Date.parse(value.day))!==value.day||!count(value.requests)||!count(value.elapsedMs)
          ||!value.statuses||typeof value.statuses!=='object'||Array.isArray(value.statuses)
          ||Object.entries(value.statuses).some(([key,n])=>!(/^[1-5]\d\d$/.test(key))||!count(n))
          ||Object.values(value.statuses).reduce((a,b)=>a+b,0)>value.requests)throw unavailable();
        return value;
      }finally{closeSync(fd);}
    }catch{throw unavailable();}
  }
  write(value){
    const temp=join(this.dir,`.search-${randomBytes(12).toString('hex')}`);let fd;
    try{
      fd=openSync(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
      writeFileSync(fd,JSON.stringify(value)+'\n');fsyncSync(fd);closeSync(fd);fd=undefined;
      renameSync(temp,this.path);const directory=openSync(this.dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
      try{fsyncSync(directory);}finally{closeSync(directory);}
    }catch{throw unavailable();}
    finally{if(fd!==undefined)closeSync(fd);try{unlinkSync(temp);}catch{}}
  }
  reserve(){
    if(!Number.isSafeInteger(this.limit)||this.limit<1||this.limit>1_000_000)throw unavailable();
    const day=dayOf(this.now()),old=this.read();
    if(old&&old.day>day)throw unavailable();
    const value=old?.day===day?old:{day,requests:0,statuses:{},elapsedMs:0};
    if(value.requests>=this.limit)throw Object.assign(new Error('Search limit reached. Try again tomorrow.'),{status:429});
    value.requests++;this.write(value);return day;
  }
  finish(day,status,elapsedMs){
    const value=this.read();if(!value||value.day!==day)return;
    if(!Number.isInteger(status)||status<100||status>599||!count(elapsedMs))throw unavailable();
    value.statuses[status]=(value.statuses[status]??0)+1;value.elapsedMs+=elapsedMs;this.write(value);
  }
}
