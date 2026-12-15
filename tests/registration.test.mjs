import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApplication} from '../server/index.mjs';
import {listenFixture} from './fixtures/http.mjs';
async function fixture(t){
 const dataDir=await mkdtemp(join(tmpdir(),'threebody-register-')),mail=[];
 const app=createApplication({dataDir,publicRegistration:true,setupToken:'operator-private-token',sendMail:async value=>mail.push(value)});
 t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});const origin=await listenFixture(app.server);
 function client(){let cookie='';return async(path,body)=>{const r=await fetch(origin+'/api'+path,{method:body?'POST':'GET',headers:{Origin:'http://127.0.0.1:4173','X-TB-Request':'1','Content-Type':'application/json',Cookie:cookie},body:body?JSON.stringify(body):undefined});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,data:await r.json()};};}
 async function proof(client,email){assert.equal((await client('/auth/email/code',{email})).status,200);const code=mail.at(-1).text.match(/\b\d{6}\b/)[0];const r=await client('/auth/register/verify',{email,code});assert.equal(r.status,200);return r.data.registrationToken;}
 return {app,mail,client,proof};
}
test('public email registration verifies before password, creates a private default group, and never claims server ownership',async t=>{
 const f=await fixture(t),a=f.client(),b=f.client(),email='a@example.invalid';
 assert.equal((await a('/auth/register',{email,password:'Test123456',registrationToken:'missing'})).status,403);
 const token=await f.proof(a,email);assert.equal((await a('/auth/register',{email,password:'Test123456',registrationToken:token,name:'Injected admin',role:'owner'})).status,201);
 const state=(await a('/state')).data;assert.equal(state.me.emailVerified,true);assert.equal(state.me.role,'member');assert.match(state.me.name,/^新朋友 /);assert.equal(state.channels.length,1);assert.equal(state.channels[0].owner_id,state.me.id);
 const tokenB=await f.proof(b,'b@example.invalid');assert.equal((await b('/auth/register',{email:'b@example.invalid',password:'Test123456',registrationToken:tokenB})).status,201);
 const other=(await b('/state')).data;assert.notEqual(other.channels[0].id,state.channels[0].id);assert.equal(other.channels.some(c=>c.id===state.channels[0].id),false);
 assert.equal((await b('/channels/'+state.channels[0].id+'/messages')).status,404);
 assert.equal((await f.client()('/auth/register',{email,password:'Test123456',registrationToken:token})).status,403);
 const login=f.client();assert.equal((await login('/login',{name:email,password:'Test123456'})).status,200);
});
test('registration proofs bind the verified email, expire, are single use and reject short passwords without consuming the proof',async t=>{
 const f=await fixture(t),a=f.client(),email='proof@example.invalid',token=await f.proof(a,email);
 assert.equal((await a('/auth/register',{email:'other@example.invalid',password:'Test123456',registrationToken:token})).status,403);
 assert.equal((await a('/auth/register',{email,password:'short',registrationToken:token})).status,400);
 f.app.db.prepare('UPDATE registration_tickets SET expires=0').run();
 assert.equal((await a('/auth/register',{email,password:'Test123456',registrationToken:token})).status,403);
 assert.equal(f.app.db.prepare('SELECT COUNT(*) n FROM users').get().n,0);
});
test('English registration preserves the chosen language and localizes the default profile and project',async t=>{
 const f=await fixture(t),a=f.client(),email='english@example.invalid',registrationToken=await f.proof(a,email);
 assert.equal((await a('/auth/register',{email,password:'Test123456',registrationToken,language:'unsupported'})).status,400);
 assert.equal((await a('/auth/register',{email,password:'Test123456',registrationToken,language:'en'})).status,201);
 const state=(await a('/state')).data;assert.equal(state.me.language,'en');assert.match(state.me.name,/^New friend /);assert.equal(state.channels[0].name,'My project group');
});
test('group invitations join existing registered users without granting computer or server authority',async t=>{
 const f=await fixture(t),a=f.client(),b=f.client();
 for(const [c,email] of [[a,'invite-a@example.invalid'],[b,'invite-b@example.invalid']]){const registrationToken=await f.proof(c,email);assert.equal((await c('/auth/register',{email,password:'Test123456',registrationToken})).status,201);}
 const group=(await a('/state')).data.channels[0],foreign=(await b('/invites',{channels:[group.id]}));assert.equal(foreign.status,404);
 const invitation=await a('/invites',{channels:[group.id]});assert.equal(invitation.status,201);
 assert.equal((await b('/invites/accept',{token:invitation.data.token})).status,200);
 assert.equal((await b('/state')).data.me.role,'member');assert.equal((await b('/state')).data.channels.some(c=>c.id===group.id),true);
 assert.equal((await b('/invites/accept',{token:invitation.data.token})).status,410);
 assert.equal(f.app.db.prepare('SELECT COUNT(*) n FROM execution_grants').get().n,0);
});
