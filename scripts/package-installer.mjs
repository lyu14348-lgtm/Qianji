import {readFile,writeFile,access} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {sourceFingerprint} from './source-fingerprint.mjs';
const root=resolve('.'),version=JSON.parse(await readFile('package.json','utf8')).version;
const proof=JSON.parse(await readFile(`docs/evidence/code-checks-v${version}.json`,'utf8'));
const runtime=JSON.parse(await readFile(`docs/evidence/runtime-smoke-v${version}.json`,'utf8'));
const sourceHash=await sourceFingerprint();
if(proof.sourceHash!==sourceHash||runtime.codeSourceHash!==sourceHash||proof.codeTests.failed||runtime.browserFixtureTests<7||!runtime.packagedWindowsDesktopTest)throw Error('Verify this exact source and Windows distribution before creating an installer');
const compiler=process.env.TB_INNO_COMPILER;
if(!compiler)throw Error('Set TB_INNO_COMPILER to the verified official ISCC.exe');
const installer=resolve('..',`Qianji-Community-Setup-${version}.exe`);
try{await access(installer);throw Error('Existing installers are immutable');}catch(e){if(e.code!=='ENOENT')throw e;}
await promisify(execFile)(compiler,['/Qp',`/DAppVersion=${version}`,`/DProjectRoot=${root}`,resolve('desktop/installer.iss')],{windowsHide:true,maxBuffer:2e6});
const bytes=await readFile(installer);const report={version,installer,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),codeSourceHash:sourceHash,perUser:true,desktopShortcut:true,startMenuShortcut:true,uninstaller:true,codeSigned:false,installed:false};
await writeFile(`docs/evidence/windows-installer-v${version}.json`,JSON.stringify(report,null,2));console.log(JSON.stringify(report));
