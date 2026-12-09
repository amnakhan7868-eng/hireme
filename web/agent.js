// HirePilot agent screens: Master CV, job search agent, Apply, Outbox, Networking, Alerts.
// Loaded before the main script in index.html; uses its helpers (S, sb, USER, $, esc, ai, save, go, head, toast, chk...) at call time.
// Rule throughout: the agent prepares; nothing leaves your account until you press "Approve & send".

// ---------- small helpers ----------
const today=()=>new Date().toISOString().slice(0,10);
const plusDays=n=>new Date(Date.now()+n*864e5).toISOString().slice(0,10);
const copyText=t=>{navigator.clipboard&&navigator.clipboard.writeText(t);toast("Copied.")};
const safeHttps=u=>/^https:\/\//.test(u||"")?u:"";
const lines=s=>String(s||"").split("\n").map(x=>x.trim()).filter(Boolean);
async function agentCall(action,extra={}){
 const data=await invokeFn("agent",{action,...extra});
 if(data&&data.error)throw new AppError(data.error,{retryAfter:data.retry_after,code:data.code});return data}
function dlBlob(blob,name){const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000)}

// ---------- browser libraries, loaded only when needed ----------
// Pinned versions + Subresource Integrity hashes: the browser refuses a file whose bytes differ (tampered CDN).
// To upgrade: change the URL, then recompute with  openssl dgst -sha384 -binary FILE | openssl base64 -A
const LIBS={jspdf:["https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js","jspdf","sha384-JcnsjUPPylna1s1fvi1u12X5qjY5OL56iySh75FdtrwhO/SWXgMjoVqcKyIIWOLk"],
 pdfjs:["https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js","pdfjsLib","sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e"],
 mammoth:["https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.6.0/mammoth.browser.min.js","mammoth","sha384-nFoSjZIoH3CCp8W639jJyQkuPHinJ2NHe7on1xvlUA7SuGfJAfvMldrsoAVm6ECz"]};
const PDF_WORKER=["https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js","SnzOobpRMLXZ52iJvZm/C0fYw0OQemTXzTjIsdsfMcrCtCEe9qgzxTd3RSklO5x2"];
async function lib(k){const [u,g,sri]=LIBS[k];if(window[g])return window[g];
 await new Promise((ok,no)=>{const s=document.createElement("script");s.src=u;s.integrity=sri;s.crossOrigin="anonymous";s.referrerPolicy="no-referrer";s.onload=ok;s.onerror=()=>no(new Error("Could not load a helper library. Check your connection."));document.head.appendChild(s)});return window[g]}
/** Workers cannot carry an integrity attribute, so the PDF worker is downloaded, hash-checked, then run from a blob URL. */
let workerUrl=null;
async function pdfWorker(){if(workerUrl)return workerUrl;const r=await fetch(PDF_WORKER[0],{mode:"cors",credentials:"omit",referrerPolicy:"no-referrer"});const buf=await r.arrayBuffer();
 const h=btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-384",buf))));if(h!==PDF_WORKER[1])throw new Error("PDF reader failed its integrity check.");
 return workerUrl=URL.createObjectURL(new Blob([buf],{type:"text/javascript"}))}
/** Text from PDF/DOCX/TXT in the browser (scanned PDFs have no text layer and come back empty). */
async function fileText(f,ext){if(ext==="txt"||ext==="md")return f.text();const buf=await f.arrayBuffer();
 if(ext==="pdf"){const pj=await lib("pdfjs");pj.GlobalWorkerOptions.workerSrc=await pdfWorker();
  const doc=await pj.getDocument({data:buf}).promise,out=[];
  for(let i=1;i<=doc.numPages;i++){const c=await (await doc.getPage(i)).getTextContent();out.push(c.items.map(t=>t.str+(t.hasEOL?"\n":" ")).join(""))}
  return out.join("\n").replace(/[ \t]+\n/g,"\n").trim()}
 if(ext==="docx")return ((await (await lib("mammoth")).extractRawText({arrayBuffer:buf})).value||"").trim();return ""}
/** ATS-friendly PDF: real selectable text, one column, standard font, clear headings. */
async function textPdf(text,title){const {jsPDF}=await lib("jspdf");const d=new jsPDF({unit:"pt",format:"a4"});
 const W=d.internal.pageSize.getWidth(),H=d.internal.pageSize.getHeight(),M=50;let y=M,first=true;d.setProperties({title});
 const put=(t,size,bold,indent=0,gap=3.5)=>{d.setFont("helvetica",bold?"bold":"normal");d.setFontSize(size);
  for(const ln of d.splitTextToSize(t,W-2*M-indent)){if(y+size>H-M){d.addPage();y=M}d.text(ln,M+indent,y+size);y+=size+gap}};
 for(const raw of String(text).replace(/\r/g,"").split("\n")){const l=raw.trim();if(!l){y+=5;continue}
  if(first){put(l,17,true,0,6);first=false;continue}
  if(/^[A-Z][A-Z0-9 &/,()'.-]{2,45}:?$/.test(l)){y+=7;put(l.replace(/:$/,""),11.5,true,0,2);d.setDrawColor(170);d.line(M,y,W-M,y);y+=6;continue}
  const b=l.match(/^[-•*]\s+(.*)/);if(b){put("•  "+b[1],10.5,false,10);continue}put(l,10.5,false)}
 return d.output("blob")}
/** Saves a generated file in your private storage folder so it can be attached to an email. */
async function stash(blob,name){const path=`${USER.id}/gen-${Date.now()}-${name.replace(/[^\w.-]/g,"_")}`;
 await chk(sb.storage.from("cvs").upload(path,blob,{contentType:"application/pdf"}));return {path,filename:name}}
const myName=()=>(S.master.contact&&S.master.contact.name)||P().name||"Candidate";
const fileBase=()=>myName().replace(/[^\w]+/g,"_");

// ======================= 1. Master CV =======================
const MCV={experience:["Experience",[["title","Job title"],["org","Organisation"],["location","Location"],["start","Start (e.g. Jan 2021)"],["end","End or Present"],["bullets","Responsibilities and achievements, one per line",1]]],
 education:["Education",[["degree","Degree"],["institution","Institution"],["location","Location"],["start","Start"],["end","End"],["details","Grade, thesis, honours",1]]],
 certifications:["Certifications",[["name","Name"],["issuer","Issuer"],["year","Year"]]],trainings:["Trainings and courses",[["name","Name"],["provider","Provider"],["year","Year"]]],
 projects:["Projects",[["name","Project"],["role","Your role"],["dates","Dates"],["details","What you did and the result",1]]],awards:["Awards",[["name","Award"],["year","Year"],["details","Details",1]]],
 publications:["Publications",[["title","Title"],["venue","Journal or publisher"],["year","Year"]]],volunteering:["Volunteering",[["role","Role"],["org","Organisation"],["dates","Dates"],["details","Details",1]]],
 languages:["Languages",[["language","Language"],["level","Level"]]],memberships:["Memberships",[["name","Body"],["details","Details"]]],references:["References",[["name","Name"],["title","Title and organisation"],["contact","Email or phone"]]]};
const CONTACT=[["name","Full name"],["email","Email"],["phone","Phone"],["location","City, country"],["linkedin","LinkedIn URL"],["website","Website or portfolio"]];
function cleanMaster(m){const o={contact:{},summary:"",skills:""};if(!m||typeof m!=="object")return o;
 CONTACT.forEach(([k])=>{const v=m.contact&&m.contact[k];if(v)o.contact[k]=String(v)});o.summary=String(m.summary||"");o.skills=Array.isArray(m.skills)?m.skills.join(", "):String(m.skills||"");
 for(const [s,[,fs]] of Object.entries(MCV)){o[s]=(Array.isArray(m[s])?m[s]:[]).filter(x=>x&&typeof x==="object").map(x=>{const r={};fs.forEach(([k])=>{const v=x[k];r[k]=Array.isArray(v)?v.join("\n"):String(v??"")});return r})}
 return o}
/** Same layout as masterCvText() on the server. */
function masterText(cv){if(!cv)return"";const c=cv.contact||{},out=[],ln=(...x)=>x.filter(v=>v&&String(v).trim()).join(" | ");
 if(c.name)out.push(c.name,ln(c.email,c.phone,c.location,c.linkedin,c.website));if(cv.summary)out.push("","SUMMARY",cv.summary);
 const sec=(t,k,f)=>{const xs=cv[k]||[];if(xs.length)out.push("",t,...xs.map(f))};
 sec("EXPERIENCE","experience",x=>`${ln(x.title,x.org,x.location,[x.start,x.end].filter(Boolean).join(" - "))}\n${lines(x.bullets).map(b=>"- "+b.replace(/^[-•*]\s*/,"")).join("\n")}`);
 sec("EDUCATION","education",x=>ln(x.degree,x.institution,x.location,[x.start,x.end].filter(Boolean).join(" - "))+(x.details?"\n  "+x.details:""));
 if(cv.skills)out.push("","SKILLS",cv.skills);
 sec("CERTIFICATIONS","certifications",x=>"- "+ln(x.name,x.issuer,x.year));sec("TRAININGS","trainings",x=>"- "+ln(x.name,x.provider,x.year));
 sec("PROJECTS","projects",x=>`- ${ln(x.name,x.role,x.dates)}${x.details?": "+x.details:""}`);sec("AWARDS","awards",x=>`- ${ln(x.name,x.year)}${x.details?": "+x.details:""}`);
 sec("PUBLICATIONS","publications",x=>"- "+ln(x.title,x.venue,x.year));sec("VOLUNTEERING","volunteering",x=>`- ${ln(x.role,x.org,x.dates)}${x.details?": "+x.details:""}`);
 sec("LANGUAGES","languages",x=>"- "+ln(x.language,x.level));sec("MEMBERSHIPS","memberships",x=>"- "+ln(x.name,x.details));
 return out.join("\n").trim()}
const mFilled=()=>masterText(S.master).length>40;
let MQ=[];
function mastercv(){const m=S.master=cleanMaster(S.master);
 $("#main").innerHTML=head("Master CV","Every role, achievement, project and qualification in one place. Each tailored CV is cut from this, so nothing has to be invented.")+
 `<div class="card"><button onclick="mcvBuild(this)">${mFilled()?"Update from my CV and files with AI":"Build from my CV and files with AI"}</button><button class="g" onclick="mcvGaps(this)">Find gaps (AI asks you questions)</button><button class="g" onclick="mcvPdf(this)">Download PDF</button><button class="g" onclick="copyText(masterText(S.master))">Copy as text</button>
 <div class="note" style="margin:10px 0 0">The AI reads your CV text and uploaded files and only records what they say. Review every section: you are the source of truth.</div>
 ${MQ.length?`<div style="margin-top:12px"><b>Questions to complete your record</b>${MQ.map((q,i)=>`<label style="display:block;margin-top:8px;text-transform:none;letter-spacing:0">${i+1}. ${esc(q)}</label><textarea id="mq${i}" style="min-height:60px"></textarea>`).join("")}<button onclick="mcvAnswers(this)">Add my answers to the master CV</button><button class="g" onclick="MQ=[];mastercv()">Close</button></div>`:""}</div>
 <div class="card"><b>Contact</b><div class="row">${CONTACT.map(([k,l])=>`<div><label>${l}</label><input data-c="${k}" value="${esc(m.contact[k])}" onchange="mset(this)"></div>`).join("")}</div>
 <label>Professional summary</label><textarea data-f="summary" onchange="mset(this)">${esc(m.summary)}</textarea><label>Skills (comma separated or one per line)</label><textarea data-f="skills" onchange="mset(this)">${esc(m.skills)}</textarea></div>`+
 Object.entries(MCV).map(([s,[t,fs]])=>`<div class="card"><b>${t}</b> <span class="pill">${m[s].length}</span>${m[s].map((x,i)=>`<div class="entry"><div class="row">${fs.map(([k,l,big])=>`<div${big?' style="grid-column:1/-1"':""}><label>${l}</label>${big?`<textarea data-s="${s}" data-i="${i}" data-k="${k}" onchange="mset(this)">${esc(x[k])}</textarea>`:`<input data-s="${s}" data-i="${i}" data-k="${k}" value="${esc(x[k])}" onchange="mset(this)">`}</div>`).join("")}</div><button class="g" onclick="mdel('${s}',${i})">Remove</button></div>`).join("")}<div><button class="g" onclick="madd('${s}')">+ Add</button></div></div>`).join("")}
function mset(el){const d=el.dataset,v=el.value;if(d.c)S.master.contact[d.c]=v;else if(d.f)S.master[d.f]=v;else S.master[d.s][+d.i][d.k]=v;save()}
function madd(s){const r={};MCV[s][1].forEach(([k])=>r[k]="");S.master[s].push(r);mastercv()}
function mdel(s,i){if(confirm("Remove this entry?")){S.master[s].splice(i,1);save();mastercv()}}
const MCV_SCHEMA=`{"contact":{"name","email","phone","location","linkedin","website"},"summary":"","skills":"comma separated",${Object.entries(MCV).map(([s,[,fs]])=>`"${s}":[{${fs.map(f=>`"${f[0]}"`).join(",")}}]`).join(",")}} (experience.bullets = one achievement per line)`;
async function mcvBuild(b){await busyBtn(b,"Reading your files…",async()=>{
 const docs=await chk(sb.from("documents").select("filename,extracted_text").not("extracted_text","is",null));
 const src=[P().cv&&"CV TEXT:\n"+P().cv,P().parsed&&"EARLIER EXTRACTION:\n"+P().parsed,...docs.map(d=>`FILE ${d.filename}:\n${String(d.extracted_text).slice(0,15000)}`)].filter(Boolean).join("\n\n");
 if(!src&&!mFilled())throw new Error("Add your CV text or upload a CV file in My Career Profile first.");
 const r=await ai(`Build a COMPLETE master CV as JSON from all candidate data below. Use only facts that are stated; never invent employers, dates, numbers or skills. Keep every role, project, training, award, publication and qualification: this is the comprehensive record, so do not shorten or drop anything. Merge with the EXISTING MASTER CV: keep its entries, add what is missing, never duplicate.\nSchema: ${MCV_SCHEMA}\nEXISTING MASTER CV:\n${JSON.stringify(S.master)}\nPROFILE:\n${PF.map(([k,l])=>P()[k]?l+": "+P()[k]:"").filter(Boolean).join("\n")}\n${src}`,null,true);
 if(!r)return;S.master=cleanMaster(r);await save();toast("Master CV updated. Review each section.");mastercv()})}
async function mcvGaps(b){await busyBtn(b,"Looking for gaps…",async()=>{
 const r=await ai(`Review this master CV and list up to 10 specific questions whose answers would make it complete and stronger for UN/NGO, government and corporate applications: missing dates, results and numbers the candidate may know, responsibilities, tools, languages, certifications, trainings, publications, awards, volunteering. Ask only about things that are missing or vague. JSON {"questions":["..."]}\n${masterText(S.master)||ctx()}`,null,true);
 MQ=(r&&Array.isArray(r.questions)?r.questions:[]).slice(0,10).map(String);if(!MQ.length)toast("No obvious gaps found.");mastercv()})}
async function mcvAnswers(b){const qa=MQ.map((q,i)=>[q,($("#mq"+i)||{}).value||""]).filter(x=>x[1].trim());if(!qa.length)return toast("Answer at least one question.");
 await busyBtn(b,"Adding…",async()=>{const r=await ai(`Update the master CV JSON with the candidate's answers. Add ONLY facts stated in the answers; keep everything else unchanged. Schema: ${MCV_SCHEMA}\nMASTER CV:\n${JSON.stringify(S.master)}\nANSWERS:\n${qa.map(([q,a])=>"Q: "+q+"\nA: "+a).join("\n\n")}`,null,true);
  if(!r)return;S.master=cleanMaster(r);MQ=[];await save();toast("Answers added.");mastercv()})}
async function mcvPdf(b){if(!mFilled())return toast("The master CV is empty.");await busyBtn(b,"Building PDF…",async()=>dlBlob(await textPdf(masterText(S.master),myName()+" Master CV"),fileBase()+"_Master_CV.pdf"))}

// ======================= 2. Find jobs: the search agent =======================
const PROV=[["reliefweb","ReliefWeb: UN agencies, INGOs, NGOs, governments","Country: ISO3|ReliefWeb id","PAK|182"],["un_careers","UN Careers / Inspira (UN Secretariat)","",""],
 ["undp","UNDP jobs","Keyword (optional)",""],["workday","Workday career sites (UNHCR and many multinationals)","One per line: host|tenant|site|name","unhcr.wd3.myworkdayjobs.com|unhcr|External|UNHCR"],
 ["rss","RSS feeds (Mustakbil Pakistan, WHO, any board with a feed)","One per line: feed URL|name","https://rss.mustakbil.com/jobs-rss?c=162|Mustakbil\nhttps://careers.who.int/careersection/feed/joblist.rss?portal=101430233&searchtype=3&lang=en|WHO"],
 ["jsearch","Google for Jobs via JSearch (LinkedIn, Indeed, Rozee, company sites)","Search queries, one per line (blank = your target roles)",""],
 ["greenhouse","Greenhouse company boards (startups, MNCs)","Board names, comma separated",""],["lever","Lever company boards","Board names, comma separated",""],["ashby","Ashby company boards","Board names, comma separated",""],
 ["remotive","Remotive (remote jobs)","",""],["arbeitnow","Arbeitnow (Europe)","",""]];
const DEFAULT_ON=["reliefweb","un_careers","undp","workday","rss"];
function cfgText(p,c){c=c||{};switch(p){case"reliefweb":return c.country_iso3?`${c.country_iso3}|${c.country_id||""}`:"";case"undp":return c.keyword||"";
 case"workday":return (c.sites||[]).map(s=>[s.host,s.tenant,s.site,s.name].join("|")).join("\n");case"rss":return (c.feeds||[]).map(f=>f.url+(f.name?"|"+f.name:"")).join("\n");
 case"jsearch":return (c.queries||[]).join("\n");case"greenhouse":case"lever":case"ashby":return c.boards||"";default:return""}}
function cfgParse(p,t){switch(p){case"reliefweb":{const [a,b]=t.split("|");return {country_iso3:(a||"PAK").trim().toUpperCase(),country_id:+(b||182)}}case"undp":return {keyword:t.trim()};
 case"workday":return {sites:lines(t).map(l=>{const [host,tenant,site,name]=l.split("|").map(x=>(x||"").trim());return {host,tenant,site,name}})};
 case"rss":return {feeds:lines(t).map(l=>{const [url,name]=l.split("|").map(x=>(x||"").trim());return {url,name}})};case"jsearch":return {queries:lines(t),country:"pk",date_posted:"week"};
 case"greenhouse":case"lever":case"ashby":return {boards:t.trim()};default:return {}}}
const PORTALS=[["UN Careers (Inspira)","https://careers.un.org"],["UNDP","https://jobs.undp.org"],["UNICEF","https://jobs.unicef.org"],["WHO","https://careers.who.int"],["UNHCR","https://unhcr.wd3.myworkdayjobs.com/External"],["IOM","https://www.iom.int/careers"],["WFP","https://www.wfp.org/careers"],["World Bank Group","https://www.worldbank.org/en/about/careers"],["ADB","https://www.adb.org/work-with-us/careers"],["ReliefWeb","https://reliefweb.int/jobs"],["Impactpool","https://www.impactpool.org/jobs"],["Devex","https://www.devex.com/jobs"],["DevNetJobs","https://www.devnetjobs.org"],["NJP (Pakistan govt)","https://www.njp.gov.pk"],["FPSC","https://www.fpsc.gov.pk"],["PPSC","https://www.ppsc.gop.pk"],["Rozee.pk","https://www.rozee.pk"],["Mustakbil","https://www.mustakbil.com"],["LinkedIn Jobs","https://www.linkedin.com/jobs/"],["Indeed Pakistan","https://pk.indeed.com"],["Bayt (Gulf)","https://www.bayt.com"],["GulfTalent","https://www.gulftalent.com"]];
const SRC_NAME={reliefweb:"ReliefWeb",un_careers:"UN Careers",undp:"UNDP",workday:"Workday",rss:"Job board feed",jsearch:"Google for Jobs",greenhouse:"Greenhouse",lever:"Lever",ashby:"Ashby",remotive:"Remotive",arbeitnow:"Arbeitnow",manual:"Added by you"};
let JF={q:"",min:0,sector:"",source:"",showDismissed:false,setup:false};
function jobs(){const now=today(),pr=S.prefs,kw=(pr.keywords&&pr.keywords.length?pr.keywords:lines(String(P().targets||"").replace(/,/g,"\n")));
 const list=S.jobs.filter(j=>(JF.showDismissed||!j.dismissed)&&(j.title+j.company+j.location).toLowerCase().includes(JF.q.toLowerCase())&&(j.score??100)>=JF.min&&(!JF.sector||j.sector===JF.sector)&&(!JF.source||j.source===JF.source))
  .sort((a,b)=>(b.score??-1)-(a.score??-1)||String(b.first||"").localeCompare(String(a.first||"")));
 const srcs=[...new Set(S.jobs.map(j=>j.source))],on=PROV.filter(([p])=>S.sources[p]?S.sources[p].enabled:false).length;
 $("#main").innerHTML=head("Find Jobs","The agent searches UN, development, government and company job boards every morning, scores each vacancy against your master CV, and alerts you to strong matches.")+
 `<div class="card"><b>Search agent</b> <span class="pill">${on} source${on===1?"":"s"} on</span>${S.lastRun?`<small class="muted"> · last run ${esc(S.lastRun.slice(0,16).replace("T"," "))}</small>`:""}<br>
 <button onclick="runSearchNow(this)">Run search now</button><button class="g" onclick="JF.setup=!JF.setup;jobs()">${JF.setup?"Hide":"Search settings"}</button>
 ${JF.setup?`<div class="row" style="margin-top:12px"><div><label>Keywords / roles (one per line)</label><textarea id="sp_k">${esc(kw.join("\n"))}</textarea></div><div><label>Exclude titles containing (one per line)</label><textarea id="sp_x">${esc((pr.exclude||[]).join("\n"))}</textarea></div>
 <div><label>Locations (one per line, blank = anywhere)</label><textarea id="sp_l">${esc((pr.locations||["Pakistan"]).join("\n"))}</textarea></div><div><label>Sectors (none ticked = all)</label><div>${SECTORS.map(s=>`<label style="display:inline-block;margin:4px 10px 4px 0;text-transform:none"><input type="checkbox" class="sp_s" value="${s}" style="width:auto;margin:0 4px 0 0" ${(pr.sectors||[]).includes(s)?"checked":""}>${s}</label>`).join("")}</div>
 <label style="text-transform:none"><input type="checkbox" id="sp_r" style="width:auto;margin:0 4px 0 0" ${pr.remote_ok!==false?"checked":""}>Include remote / home-based roles</label><label>Alert me from match %</label><input id="sp_m" type="number" min="0" max="100" value="${S.cfg.min_match}"></div></div>
 <b>Sources</b>${PROV.map(([p,l,hint,def])=>{const s=S.sources[p],en=s?s.enabled:false,txt=s?cfgText(p,s.config):def;
  return `<div class="src"><label style="text-transform:none;letter-spacing:0;font-size:14px;color:var(--ink)"><input type="checkbox" id="so_${p}" style="width:auto;margin:0 6px 0 0" ${en||(!s&&!Object.keys(S.sources).length&&DEFAULT_ON.includes(p))?"checked":""}>${l}</label>${p==="jsearch"&&!S.status.jsearch?'<small class="muted"> needs JSEARCH_API_KEY on the server</small>':""}${p==="reliefweb"&&!S.status.reliefweb_api?'<small class="muted"> ReliefWeb blocks cloud servers: request a free app name at apidoc.reliefweb.int and set RELIEFWEB_APPNAME</small>':""}${hint?`<textarea id="sc_${p}" placeholder="${esc(hint)}" style="min-height:${p==="rss"||p==="workday"?70:40}px">${esc(txt)}</textarea>`:""}</div>`}).join("")}
 <button onclick="saveSearch(this)">Save search settings</button>`:""}</div>
 <div class="card"><b>Add a vacancy yourself</b> <small class="muted">from a newspaper, WhatsApp, LinkedIn post, PDF or any site</small><label style="display:block;margin-top:10px">Paste the full vacancy text</label><textarea id="j_paste" placeholder="Paste the advert here and let AI fill the fields below"></textarea><button class="g" onclick="parseVacancy(this)">Fill fields with AI</button>
 <div class="row"><div><label>Title</label><input id="j_t"></div><div><label>Company</label><input id="j_c"></div><div><label>Location</label><input id="j_l"></div><div><label>Application URL</label><input id="j_u"></div><div><label>Apply-by email (if the ad gives one)</label><input id="j_e" type="email"></div><div><label>Deadline</label><input id="j_d" type="date"></div></div><label>Job description</label><textarea id="j_x"></textarea><button onclick="addJob()">Add job</button></div>
 <details class="card"><summary><b>Sites without a feed: check these yourself</b></summary><p class="sub" style="margin-top:8px">These portals do not publish a feed the agent can read (or block automated access). Open them, then paste good vacancies above.</p>${PORTALS.map(([n,u])=>`<a class="pill" style="margin:3px" href="${u}" target="_blank" rel="noopener">${esc(n)}</a>`).join("")}</details>
 <div class="card row"><div><label>Search</label><input value="${esc(JF.q)}" onchange="JF.q=this.value;jobs()"></div><div><label>Min match %</label><input type="number" value="${JF.min}" onchange="JF.min=+this.value;jobs()"></div>
 <div><label>Sector</label><select onchange="JF.sector=this.value;jobs()"><option value="">All</option>${SECTORS.map(s=>`<option ${JF.sector===s?"selected":""}>${s}</option>`).join("")}</select></div><div><label>Source</label><select onchange="JF.source=this.value;jobs()"><option value="">All</option>${srcs.map(s=>`<option value="${esc(s)}" ${JF.source===s?"selected":""}>${esc(SRC_NAME[s]||s)}</option>`).join("")}</select></div>
 <label style="text-transform:none"><input type="checkbox" style="width:auto;margin:0 4px 0 0" ${JF.showDismissed?"checked":""} onchange="JF.showDismissed=this.checked;jobs()">Show dismissed</label></div>
 <p class="sub">${list.length} vacanc${list.length===1?"y":"ies"}</p>
 ${list.slice(0,150).map(j=>{const ex=j.deadline&&j.deadline<now;return `<div class="card solid"${j.dismissed?' style="opacity:.6"':""}><b>${esc(j.title)}</b> · ${esc(j.company)} ${j.location?"· "+esc(j.location):""} ${j.score!=null?ring(j.score):""}${j.sector?`<span class="pill">${esc(j.sector)}</span>`:""}${j.isNew?'<span class="pill">New</span>':""}${ex?`<span class="pill b">Deadline passed</span>`:""}
 <br><small class="muted">${esc(SRC_NAME[j.source]||j.source)}${j.deadline?" · deadline "+esc(j.deadline):""}${j.applyEmail?" · apply by email":""} · ${esc(j.status)}</small>${safeHttps(j.url)?` · <a href="${esc(j.url)}" target="_blank" rel="noopener">Open advert</a>`:""}
 ${j.why?`<p>${esc(j.why)}</p>`:""}${((j.missing||[]).length?`<div class="gaps"><span class="muted">Gaps</span>${j.missing.map(m=>`<span class="pill w">${esc(m)}</span>`).join("")}</div>`:"")}<br>
 <button onclick="sel='${j.id}';go('Apply')">Apply</button><button class="g" onclick="score('${j.id}',this)">${j.score!=null?"Re-score":"Score match"}</button><button class="g" onclick="sel='${j.id}';go('Networking')">Find people</button><button class="g" onclick="dismiss('${j.id}')">${j.dismissed?"Restore":"Dismiss"}</button><button class="g" onclick="del('${j.id}')">Delete</button></div>`}).join("")||empty("search","No jobs yet","Turn on job sources in Search settings, then run a search. Or paste a vacancy above.",`<button onclick="JF.setup=true;jobs()">Open search settings</button>`)}`;
 const fresh=S.jobs.filter(j=>j.isNew).map(j=>j.id);if(fresh.length){sb.from("jobs").update({is_new:false}).in("id",fresh).then(()=>{});S.jobs.forEach(j=>j.isNew=false)}}
function dismiss(id){const j=J(id);j.dismissed=!j.dismissed;save();jobs()}
async function saveSearch(b){await busyBtn(b,"Saving…",async()=>{await storeSearch();toast("Search settings saved.");jobs()})}
/** Saves what is on the settings panel (keywords, filters, ticked sources). Used by Save and by Run search now. */
async function storeSearch(){
 S.prefs={keywords:lines($("#sp_k").value),exclude:lines($("#sp_x").value),locations:lines($("#sp_l").value),sectors:[...document.querySelectorAll(".sp_s:checked")].map(x=>x.value),remote_ok:$("#sp_r").checked};
 S.cfg.min_match=Math.max(0,Math.min(100,+$("#sp_m").value||60));
 const rows=PROV.map(([p])=>({user_id:USER.id,provider:p,enabled:$("#so_"+p).checked,config:cfgParse(p,($("#sc_"+p)||{value:""}).value)}));
 const d=await chk(sb.from("job_sources").upsert(rows,{onConflict:"user_id,provider"}).select("*"));S.sources={};(d||rows).forEach(r=>S.sources[r.provider]=r);
 await save()}
async function runSearchNow(b){await busyBtn(b,"Searching all sources…",async()=>{
 if($("#so_un_careers"))await storeSearch(); // settings panel is open: use what is ticked there, no separate Save needed
 if(!Object.values(S.sources).some(s=>s.enabled)){JF.setup=true;jobs();throw new AppError("Tick at least one job source under Sources (for example UN Careers, UNDP jobs or RSS feeds), then press Run search now.",{code:"setup"})}
 const r=await agentCall("search");const bad=(r.sources||[]).filter(s=>s.error);
 toast(`Found ${r.found}, ${r.matched} fit your settings, ${r.added} new, ${r.good} strong matches.${bad.length?" Problem sources: "+bad.map(s=>s.provider).join(", "):""}`);await loadAll();jobs()})}
async function parseVacancy(b){const t=$("#j_paste").value.trim();if(!validate({j_paste:["required","min40"]}))return;
 await busyBtn(b,"Reading…",async()=>{const r=await ai(`Extract the vacancy details from this advert. Use only what the text says; empty string if absent. JSON {"title":"","company":"","location":"","url":"","apply_email":"","deadline":"YYYY-MM-DD or empty","description":"the full job description, cleaned"}\n${t.slice(0,15000)}`,null,true);
  if(!r)return;$("#j_t").value=r.title||"";$("#j_c").value=r.company||"";$("#j_l").value=r.location||"";$("#j_u").value=r.url||"";$("#j_e").value=r.apply_email||"";$("#j_d").value=/^\d{4}-\d\d-\d\d$/.test(r.deadline||"")?r.deadline:"";$("#j_x").value=r.description||t})}

// ======================= 3 + 4. Apply: tailored pack, then email or portal =======================
const cvBody=t=>String(t||"").split(/^=====\s*NOTES\s*=====\s*$/m)[0].trim();
const cvNotes=t=>(String(t||"").split(/^=====\s*NOTES\s*=====\s*$/m)[1]||"").trim();
async function genCv(j){return ai(`Produce an ATS-friendly CV tailored to this job using ONLY facts in the candidate data (master CV). Format: first line = full name; second line = contact details; then sections with ALL-CAPS headings (PROFESSIONAL SUMMARY, CORE SKILLS, EXPERIENCE, EDUCATION, CERTIFICATIONS, plus LANGUAGES/TRAININGS/PROJECTS if relevant); bullets start with "- ". Order skills and bullets by relevance, use strong action verbs, keep only metrics that are given, weave the job's keywords in naturally, two pages at most. For UN/NGO roles mirror the competencies in the vacancy. Do not include a photo, date of birth or references unless the job asks.\nAfter the CV write a line "=====NOTES=====" and then: 3 notable changes, and QUESTIONS FOR YOU listing missing information that would strengthen it.\n${ctx()}\n${jctx(j)}`)}
async function genCover(j,style){return ai(`Write a ${style||"Professional"} cover letter for this job. Use only real experience from the candidate data, name the organisation and role, show the 2-3 most relevant strengths with evidence, reflect the organisation's mission where the vacancy states it, avoid clichés and generic AI phrasing, under 330 words, plain text, ending with the candidate's name. If key information is missing, add a final line "[Please confirm: ...]".\n${ctx()}\n${jctx(j)}`)}
function apply(){const list=S.jobs.filter(j=>!j.dismissed);
 if(!list.length){$("#main").innerHTML=head("Apply","Your application pack for each vacancy.")+`${empty("send","Nothing to apply for yet","Run a search or paste a vacancy in Find Jobs, then come back here.",`<button onclick="go('Find Jobs')">Go to Find Jobs</button>`)}`;return}
 if(!J()||J().dismissed)sel=list.slice().sort((a,b)=>(b.score??-1)-(a.score??-1))[0].id;const j=J(),ok=x=>x?'<span class="pill ok">Done</span>':'<span class="pill n">To do</span>';
 $("#main").innerHTML=head("Apply","Tailored CV, cover letter, ATS check and screening answers for one vacancy, then submit by email (with your approval) or on the employer's site.")+
 `<div class="card">${jsel()}${needProfile()}<b>${esc(j.title)}</b> · ${esc(j.company)} ${j.score!=null?ring(j.score):""}${j.sector?`<span class="pill">${esc(j.sector)}</span>`:""}<br><small class="muted">${esc(j.location||"")}${j.deadline?" · deadline "+esc(j.deadline):""} · status: ${esc(j.status)}</small>
 ${j.howTo?`<details><summary>How to apply (from the advert)</summary><div class="out">${esc(j.howTo)}</div></details>`:""}<details><summary>Job description</summary><div class="out">${esc(j.desc||"")}</div></details></div>
 <div class="card"><b>1. Tailored CV</b> ${ok(j.cv)}<br><button onclick="aCv(this)">${j.cv?"Regenerate":"Generate"} tailored CV</button>${j.cv?`<button class="g" onclick="aPdf('cv',this)">Download PDF</button><button class="g" onclick="sel='${j.id}';go('AI CV Optimizer')">Edit / ATS details</button>`:""}${j.cv?`<div class="out" style="max-height:260px;overflow:auto">${esc(cvBody(j.cv))}</div>${cvNotes(j.cv)?`<details><summary>Notes and questions for you</summary><div class="out">${esc(cvNotes(j.cv))}</div></details>`:""}`:""}</div>
 <div class="card"><b>2. Cover letter</b> ${ok(j.cover)}<br><select id="a_cs" style="width:auto">${["Professional","Confident","Concise","Enthusiastic","Executive"].map(s=>`<option ${j.coverStyle===s?"selected":""}>${s}</option>`).join("")}</select> <button onclick="aCl(this)">${j.cover?"Regenerate":"Generate"}</button>${j.cover?`<button class="g" onclick="aPdf('cl',this)">Download PDF</button><textarea id="a_cl" style="min-height:220px" onchange="J().cover=this.value;save()">${esc(j.cover)}</textarea>`:""}</div>
 <div class="card"><b>3. ATS check</b> ${j.ats!=null?`<span class="pill">${j.ats}/100</span>`:ok(false)}<br><button class="g" onclick="aAts(this)">Run ATS check</button>${j.atsText?`<div class="out">${esc(j.atsText)}</div>`:""}</div>
 <div class="card"><b>4. Screening questions</b> ${ok(j.answers)}<br><button class="g" onclick="aAns(this)">Draft answers to likely application-form questions</button><textarea id="a_ans" style="min-height:${j.answers?200:60}px" placeholder="Answers appear here. Edit before you paste them into the form." onchange="J().answers=this.value;save()">${esc(j.answers||"")}</textarea></div>
 <div class="card"><b>5. Submit</b><br>
 ${j.applyEmail?`<p>This advert accepts applications by email at <b>${esc(j.applyEmail)}</b>. HirePilot will prepare the email with your CV and cover letter attached; you review it in the Outbox and approve before anything is sent.</p><button onclick="aEmail(this)">Prepare email application</button>`:""}
 ${safeHttps(j.url)?`<p>${j.applyEmail?"Or apply":"Apply"} on the employer's site (forms, logins and CAPTCHAs there must be completed by you). Download the PDFs above and copy your screening answers.</p><a href="${esc(j.url)}" target="_blank" rel="noopener"><button class="g">Open application page</button></a>`:""}
 <button class="g" onclick="aDone(this)">I've submitted it</button>${j.sector==="UN"?`<div class="note" style="margin-top:10px">UN portals (Inspira, Oracle, Workday) use their own profile forms. Copy each section from your Master CV; answers in step 4 follow the UN competency style.</div>`:""}</div>
 <div class="card"><b>Batch preparation</b><p class="sub">Prepare tailored CVs and cover letters for your best unapplied matches in one go (about 2 AI calls per job).</p><button class="g" onclick="aBatch(this)">Prepare top 5 matches</button></div>`}
async function aCv(b){const j=J();if(!cvText())return toast("Fill in your Master CV first.");await busyBtn(b,"Writing…",async()=>{const r=await genCv(j);if(r){j.cv=r;await save();apply()}})}
async function aCl(b){const j=J();if(!cvText())return toast("Fill in your Master CV first.");await busyBtn(b,"Writing…",async()=>{const st=$("#a_cs").value,r=await genCover(j,st);if(r){j.cover=r;j.coverStyle=st;await save();apply()}})}
async function aAts(b){await busyBtn(b,"Checking…",async()=>{const j=J();if(!j.cv)throw new Error("Generate the tailored CV first.");
 const r=await ai(`ATS analysis of this tailored CV against the job. JSON {"score":0-100,"matched":[keywords found],"missing":[keywords absent],"format_issues":[strings],"improvements":[strings]}\nCV:\n${cvBody(j.cv)}\n${jctx(j)}`,null,true);
 if(r){j.ats=Math.round(r.score);j.atsText=`ATS score: ${j.ats}/100\nMatched: ${(r.matched||[]).join(", ")}\nMissing: ${(r.missing||[]).join(", ")}\nFormat: ${(r.format_issues||[]).join("; ")}\nImprove: ${(r.improvements||[]).join("; ")}`;await save();apply()}})}
async function aAns(b){await busyBtn(b,"Drafting…",async()=>{const j=J();
 const r=await ai(`Draft answers to the screening questions this ${j.sector||""} employer is likely to ask in its online application form: motivation for the role and organisation, relevant experience, 2-3 competency questions in STAR form${j.sector==="UN"||j.sector==="NGO"?" (use the competencies named in the vacancy, e.g. Professionalism, Teamwork, Planning and Organizing, Communication)":""}, plus notice period, salary expectation and work authorisation as placeholders like [your notice period]. Use only the candidate's real experience. Plain text, each question as a heading.\n${ctx()}\n${jctx(j)}`);
 if(r){j.answers=r;await save();apply()}})}
async function aPdf(k,b){const j=J();await busyBtn(b,"Building…",async()=>{if(k==="cv")dlBlob(await textPdf(cvBody(j.cv),myName()+" CV"),`${fileBase()}_CV_${j.company.replace(/[^\w]+/g,"_")}.pdf`);
 else dlBlob(await textPdf(myName()+"\n\n"+j.cover,myName()+" Cover Letter"),`${fileBase()}_Cover_Letter_${j.company.replace(/[^\w]+/g,"_")}.pdf`)})}
async function aEmail(b){const j=J();if(!j.cv||!j.cover)return toast("Generate the tailored CV and cover letter first (steps 1 and 2).");
 await busyBtn(b,"Preparing email…",async()=>{await save();if(!j.appId)throw new Error("Still saving this job. Try again in a moment.");
  const e=await ai(`Write a short application email (under 130 words) for "${j.title}" at ${j.company}. Mention the attached CV and cover letter, the 2 strongest relevant points from the candidate data, and close politely with the candidate's name and phone if known. If the advert gives a reference/vacancy number or a required subject line, use it in the subject. JSON {"subject":"...","body":"..."}\n${ctx()}\n${jctx(j)}\nHOW TO APPLY: ${j.howTo||""}`,null,true);
  if(!e||!e.body)return;
  const a1=await stash(await textPdf(cvBody(j.cv),myName()+" CV"),`${fileBase()}_CV.pdf`),a2=await stash(await textPdf(myName()+"\n\n"+j.cover,myName()+" Cover Letter"),`${fileBase()}_Cover_Letter.pdf`);
  const o=await chk(sb.from("outbox").insert({user_id:USER.id,kind:"application",application_id:j.appId,to_email:j.applyEmail,subject:String(e.subject||`Application: ${j.title}`).slice(0,300),body:e.body,attachments:[a1,a2]}).select("*").single());
  S.outbox.unshift(o);toast("Draft ready. Review it, then Approve & send.");go("Outbox")})}
function aDone(){const j=J();if(!confirm(`Mark "${j.title}" at ${j.company} as applied today? HirePilot will remind you to follow up in ${S.cfg.follow_up_days} days.`))return;
 if(["Interested","To Apply"].includes(j.status))j.status="Applied";j.applied=j.applied||today();j.followup=plusDays(S.cfg.follow_up_days);j.channel=j.channel==="email"?"email":"portal";save();toast("Marked as applied.");apply()}
async function aBatch(b){if(!cvText())return toast("Fill in your Master CV first.");const todo=S.jobs.filter(j=>!j.dismissed&&!j.expired&&["Interested","To Apply"].includes(j.status)&&!j.cv&&(j.score??0)>=S.cfg.min_match).sort((a,b)=>b.score-a.score).slice(0,5);
 if(!todo.length)return toast("No scored, unapplied matches without a CV. Score some jobs first.");
 await busyBtn(b,"Preparing…",async()=>{let n=0;for(const j of todo){b.textContent=`Preparing ${++n}/${todo.length}: ${j.company}…`;const cv=await genCv(j);if(!cv)break;j.cv=cv;const cl=await genCover(j,"Professional");if(cl){j.cover=cl;j.coverStyle="Professional"}j.status="To Apply";await save()}
  toast(`Prepared ${n} application pack(s). Open each in Apply to review and submit.`);apply()})}

// ======================= 4. Outbox: approval queue =======================
let OT="draft";
const KIND={application:"Application",follow_up:"Follow-up",outreach:"Outreach",reply:"Reply"};
const inTab=(o,k)=>k==="draft"?["draft","approved","failed"].includes(o.status):k==="sent"?["sent","sent_manually"].includes(o.status):o.status===k;
function outbox(){const xs=S.outbox.filter(o=>inTab(o,OT)),gm=!!S.status.gmail;
 $("#main").innerHTML=head("Outbox","Every email the agent prepares waits here. Nothing is sent until you approve it.")+
 `<div class="card">${gm?`Sending from <b>${esc(S.status.gmail)}</b> · daily limit ${S.cfg.daily_send_cap}`:`<div class="note" style="margin:0">Gmail is not connected, so you send each email from your own mail app: press <b>Open in my email app</b> (or Gmail on the web), attach the files shown, send it, then press <b>I've sent it</b> so HirePilot updates the application and reminds you to follow up.</div>`}
 <div style="margin-top:10px">${[["draft","To approve"],["sent","Sent"],["cancelled","Discarded"]].map(([k,l])=>`<button class="${OT===k?"":"g"}" onclick="OT='${k}';outbox()">${l} (${S.outbox.filter(o=>inTab(o,k)).length})</button>`).join("")}</div></div>
 ${xs.map(o=>{const j=o.application_id&&S.jobs.find(x=>x.appId===o.application_id),locked=!["draft","approved","failed"].includes(o.status);
  return `<div class="card"><span class="pill">${KIND[o.kind]||o.kind}</span><span class="pill${o.status==="failed"?" b":""}">${o.status}</span>${o.created_by==="agent"?'<span class="pill">drafted by agent</span>':""}${j?`<small class="muted"> ${esc(j.title)} · ${esc(j.company)}</small>`:""}
  ${o.error?`<div class="note" style="background:#fde8dc;color:var(--bad);margin-top:8px">${esc(o.error)}</div>`:""}
  <div class="row"><div><label>To</label><input id="ot_${o.id}" value="${esc(o.to_email)}" ${locked?"disabled":""}></div><div><label>Cc (optional)</label><input id="oc_${o.id}" value="${esc(o.cc||"")}" ${locked?"disabled":""}></div></div>
  <label>Subject</label><input id="os_${o.id}" value="${esc(o.subject)}" ${locked?"disabled":""}><label>Message</label><textarea id="ob_${o.id}" style="min-height:180px" ${locked?"disabled":""}>${esc(o.body)}</textarea>
  ${(o.attachments||[]).length?`<label>Attachments</label><div>${o.attachments.map((a,i)=>`<button class="g" onclick="openAtt('${o.id}',${i})">${icon("clip")}${esc(a.filename)}</button>`).join("")}</div>`:""}
  ${locked?`<small class="muted">${o.status==="sent_manually"?"Sent from your own mail app":o.sent_at?"Sent "+esc(o.sent_at.slice(0,16).replace("T"," ")):""}</small>`:
   gm?`<button onclick="oSend('${o.id}',this)">Approve &amp; send</button>`:`<button onclick="oOpen('${o.id}','app')">Open in my email app</button><button class="g" onclick="oOpen('${o.id}','gmail')">Open in Gmail (web)</button><button onclick="oManual('${o.id}',this)">I've sent it</button>`}
  ${locked?"":`<button class="g" onclick="oSave('${o.id}',this)">Save edits</button><button class="g" onclick="copyText($('#ob_${o.id}').value)">Copy text</button><button class="g" onclick="oDiscard('${o.id}')">Discard</button>`}</div>`}).join("")||empty("inbox",OT==="draft"?"Nothing waiting for approval":"Nothing here yet",OT==="draft"?"Emails the agent prepares (applications, follow-ups, replies) appear here for you to check.":"Emails you send or discard are kept here.")}`}
/** Without Gmail: open the user's own mail client with everything filled in (attachments are added by hand). */
function composeUrl(p,kind){const q=s=>encodeURIComponent(s||"");
 return kind==="gmail"?`https://mail.google.com/mail/?view=cm&fs=1&to=${q(p.to_email)}${p.cc?"&cc="+q(p.cc):""}&su=${q(p.subject)}&body=${q(p.body)}`
  :`mailto:${q(p.to_email)}?${p.cc?"cc="+q(p.cc)+"&":""}subject=${q(p.subject)}&body=${q(p.body)}`}
async function oOpen(id,kind){const o=S.outbox.find(x=>x.id===id),p=oCollect(o);
 if(!validate({["ot_"+id]:["required","email"],["oc_"+id]:["email"],["os_"+id]:["required"]}))return;
 try{await chk(sb.from("outbox").update({...p,status:"draft"}).eq("id",id));Object.assign(o,p,{status:"draft"})}catch(e){return toast("Could not save: "+e.message)}
 copyText(p.body);const url=composeUrl(p,kind);if(kind==="gmail")window.open(url,"_blank","noopener");else location.href=url;
 if((o.attachments||[]).length)toast(`Attach ${o.attachments.length} file(s): download them with the attachment buttons below. The message text is also copied.`)}
async function oManual(id,b){const o=S.outbox.find(x=>x.id===id),p=oCollect(o);
 if(!confirm(`Did you send this email to ${p.to_email}?\n\nHirePilot will mark it as sent and update the application. This cannot be undone.`))return;
 await busyBtn(b,"Saving…",async()=>{
  await chk(sb.from("outbox").update({...p,status:"draft"}).eq("id",id));await chk(sb.from("outbox").update({status:"sent_manually"}).eq("id",id));
  // Same bookkeeping the server does after an automatic send.
  const j=o.application_id&&S.jobs.find(x=>x.appId===o.application_id),fu=plusDays(S.cfg.follow_up_days);
  if(j){if(o.kind==="application"){if(["Interested","To Apply"].includes(j.status))j.status="Applied";j.applied=j.applied||today();j.channel="email"}j.followup=fu;await save();
   if(o.kind==="follow_up"){const {data:a}=await sb.from("applications").select("follow_ups_sent").eq("id",o.application_id).maybeSingle();await chk(sb.from("applications").update({follow_ups_sent:((a&&a.follow_ups_sent)||0)+1,follow_up_on:fu}).eq("id",o.application_id))}}
  if(o.contact_id)await chk(sb.from("contacts").update({status:"messaged",last_contacted_at:new Date().toISOString(),follow_up_on:plusDays(7)}).eq("id",o.contact_id));
  if(o.inbox_id)await chk(sb.from("inbox_messages").update({handled:true}).eq("id",o.inbox_id));
  toast("Recorded as sent. Follow-up reminder set.");await loadAll();outbox()})}
function oCollect(o){const v=k=>($(`#${k}_${o.id}`)||{}).value;return {to_email:(v("ot")||"").trim(),cc:(v("oc")||"").trim()||null,subject:(v("os")||"").trim(),body:v("ob")||""}}
async function oSave(id,b){const o=S.outbox.find(x=>x.id===id);await busyBtn(b,"Saving…",async()=>{const p={...oCollect(o),status:"draft"};await chk(sb.from("outbox").update(p).eq("id",id));Object.assign(o,p);toast("Saved.")})}
async function oSend(id,b){const o=S.outbox.find(x=>x.id===id),p=oCollect(o);
 if(!validate({["ot_"+id]:["required","email"],["oc_"+id]:["email"],["os_"+id]:["required"],["ob_"+id]:["required"]}))return;
 if(!S.status.gmail)return toast("Connect Gmail in Settings first, or copy the text and send it yourself.");
 if(!confirm(`Send this email from ${S.status.gmail}?\n\nTo: ${p.to_email}${p.cc?"\nCc: "+p.cc:""}\nSubject: ${p.subject}\nAttachments: ${(o.attachments||[]).map(a=>a.filename).join(", ")||"none"}`))return;
 await busyBtn(b,"Sending…",async()=>{
  // Save the exact content first (as a draft), then approve it: approval always covers what you saw.
  await chk(sb.from("outbox").update({...p,status:"draft"}).eq("id",id));await chk(sb.from("outbox").update({status:"approved"}).eq("id",id));
  try{await agentCall("send",{id});toast("Sent.")}catch(e){toast("Not sent: "+e.message)}
  await loadAll();outbox()})}
async function oDiscard(id){if(!confirm("Discard this email?"))return;await chk(sb.from("outbox").update({status:"cancelled"}).eq("id",id));S.outbox.find(x=>x.id===id).status="cancelled";outbox()}
async function openAtt(id,i){const a=S.outbox.find(x=>x.id===id).attachments[i];const {data,error}=await sb.storage.from("cvs").createSignedUrl(a.path,60);if(error)return toast(error.message);window.open(data.signedUrl,"_blank","noopener")}

// ======================= 5. Networking =======================
const liSearch=q=>"https://www.linkedin.com/search/results/people/?keywords="+encodeURIComponent(q);
const gSearch=q=>"https://www.google.com/search?q="+encodeURIComponent(q);
const CSTAT={to_contact:"To contact",messaged:"Messaged",replied:"Replied",no_reply:"No reply",not_relevant:"Not relevant"};
function networking(){const j=J(),co=j?j.company:"";
 $("#main").innerHTML=head("Networking","Find recruiters, HR and hiring managers, then send personalised messages. LinkedIn does not allow automated messaging, so you send each one yourself with one click to copy; email outreach goes through the Outbox.")+
 `<div class="card">${S.jobs.length?jsel():""}${co?`<b>Find people at ${esc(co)}</b><div style="margin-top:6px">${[["Recruiters",co+" recruiter"],["Talent acquisition",co+" talent acquisition"],["HR",co+" HR manager"],["Hiring manager",co+" "+(j.title||"")+" manager"],["Alumni / your city",co+" "+(String(P().locations||"Pakistan").split(/[,\n]/)[0]||"")]].map(([l,q])=>`<a class="pill" style="margin:3px" href="${liSearch(q)}" target="_blank" rel="noopener">LinkedIn: ${esc(l)}</a>`).join("")}<a class="pill" style="margin:3px" href="${gSearch(`site:linkedin.com/in "${co}" (recruiter OR "talent acquisition" OR "human resources" OR "HR")`)}" target="_blank" rel="noopener">Google search of LinkedIn</a></div>`:""}
 <div class="row" style="margin-top:10px"><div><label>Name</label><input id="k_n"></div><div><label>Their role</label><input id="k_r" placeholder="e.g. Talent Acquisition Partner"></div><div><label>Organisation</label><input id="k_c" value="${esc(co)}"></div><div><label>Type</label><select id="k_t">${[["recruiter","Recruiter"],["hr","HR"],["hiring_manager","Hiring manager"],["referral","Possible referral"],["other","Other"]].map(([v,l])=>`<option value="${v}">${l}</option>`).join("")}</select></div><div><label>LinkedIn profile URL</label><input id="k_u" placeholder="https://www.linkedin.com/in/..."></div><div><label>Email (if public)</label><input id="k_e" type="email"></div></div><label>Anything you know about them (shared school, post they wrote…)</label><input id="k_x"><button onclick="addContact(this)">Add contact</button></div>
 ${S.contacts.map(k=>{let m={};try{m=JSON.parse(k.message||"{}")}catch(e){m={message:k.message}}const kj=k.job_id&&S.jobs.find(x=>x.id===k.job_id);
  return `<div class="card"><b>${esc(k.name)}</b> ${k.role?"· "+esc(k.role):""} ${k.company?"· "+esc(k.company):""} <span class="pill">${CSTAT[k.status]}</span>${kj?`<small class="muted"> re: ${esc(kj.title)}</small>`:""}${k.follow_up_on&&k.status==="messaged"?`<small class="muted"> · follow up ${esc(k.follow_up_on)}</small>`:""}<br>
  ${safeHttps(k.linkedin_url)?`<a href="${esc(k.linkedin_url)}" target="_blank" rel="noopener"><button class="g">Open LinkedIn profile</button></a>`:""}<button class="g" onclick="kDraft('${k.id}',this)">${m.note?"Redraft":"Draft"} messages</button>
  <select style="width:auto" onchange="kStatus('${k.id}',this.value)">${Object.entries(CSTAT).map(([v,l])=>`<option value="${v}" ${k.status===v?"selected":""}>${l}</option>`).join("")}</select><button class="g" onclick="kDel('${k.id}')">Delete</button>
  ${m.note?`<label>Connection note <small>(${m.note.length}/300)</small></label><div class="out">${esc(m.note)}</div><button class="g" onclick="kCopy('${k.id}','note')">Copy note</button>`:""}
  ${m.message?`<label>Message after they accept</label><div class="out">${esc(m.message)}</div><button class="g" onclick="kCopy('${k.id}','message')">Copy message</button>`:""}
  ${m.email&&k.email?`<label>Email version</label><div class="out">${esc(m.email)}</div><button class="g" onclick="kEmail('${k.id}',this)">Put email in Outbox</button>`:""}</div>`}).join("")||empty("users","No contacts yet","Search LinkedIn with the links above, then add the people you want to reach.")}
 <div class="note">Good practice: personalise every note, keep it short, and never send more than a few connection requests a day. LinkedIn may restrict accounts that send many identical invitations.</div>`}
async function addContact(b){const n=$("#k_n").value.trim(),u=$("#k_u").value.trim(),e=$("#k_e").value.trim();
 if(!validate({k_n:["required"],k_u:["linkedin"],k_e:["email"]}))return;
 await busyBtn(b,"Adding…",async()=>{const k=await chk(sb.from("contacts").insert({user_id:USER.id,job_id:($("#k_c").value.trim()===(J()&&J().company)&&J())?J().id:null,name:n,role:$("#k_r").value.trim()||null,company:$("#k_c").value.trim()||null,kind:$("#k_t").value,linkedin_url:u||null,email:e||null,note:$("#k_x").value.trim()||null}).select("*").single());S.contacts.unshift(k);networking()})}
async function kDraft(id,b){const k=S.contacts.find(x=>x.id===id),j=k.job_id&&S.jobs.find(x=>x.id===k.job_id);
 await busyBtn(b,"Writing…",async()=>{const r=await ai(`Write personalised outreach from the candidate to ${k.name} (${k.role||"role unknown"} at ${k.company||"organisation unknown"}), a ${String(k.kind).replace("_"," ")}. Goal: ${j?`express interest in the "${j.title}" vacancy and ask one brief, sensible question or for consideration`:"introduce the candidate and ask about relevant opportunities"}. Professional, specific, not pushy, no flattery, no invented facts.\nJSON {"note":"LinkedIn connection note, at most 280 characters","message":"LinkedIn message after they accept, at most 110 words","subject":"email subject","email":"email version, at most 150 words, signed with the candidate's name"}\n${k.note?"WHAT THE CANDIDATE KNOWS ABOUT THEM: "+k.note+"\n":""}${j?jctx(j)+"\n":""}${ctx()}`,null,true);
  if(!r)return;if(r.note&&r.note.length>300)r.note=r.note.slice(0,297)+"…";const msg=JSON.stringify(r);await chk(sb.from("contacts").update({message:msg}).eq("id",id));k.message=msg;networking()})}
function kCopy(id,f){const k=S.contacts.find(x=>x.id===id);copyText(JSON.parse(k.message)[f]||"");if(k.status==="to_contact"&&confirm("Mark as messaged? HirePilot will remind you in 7 days if there is no reply."))kStatus(id,"messaged")}
async function kStatus(id,v){const k=S.contacts.find(x=>x.id===id),p={status:v};if(v==="messaged"){p.last_contacted_at=new Date().toISOString();p.follow_up_on=plusDays(7)}await chk(sb.from("contacts").update(p).eq("id",id));Object.assign(k,p);networking()}
async function kDel(id){if(!confirm("Delete this contact?"))return;await chk(sb.from("contacts").delete().eq("id",id));S.contacts=S.contacts.filter(x=>x.id!==id);networking()}
async function kEmail(id,b){const k=S.contacts.find(x=>x.id===id),m=JSON.parse(k.message||"{}");const ja=k.job_id&&S.jobs.find(x=>x.id===k.job_id);
 await busyBtn(b,"Adding…",async()=>{const o=await chk(sb.from("outbox").insert({user_id:USER.id,kind:"outreach",contact_id:k.id,application_id:ja&&ja.appId||null,to_email:k.email,subject:(m.subject||"Introduction").slice(0,300),body:m.email}).select("*").single());S.outbox.unshift(o);toast("Added to Outbox for your approval.");go("Outbox")})}

// ======================= 6 + 7. Alerts, inbox and replies =======================
const CAT={interview:"Interview",assessment:"Assessment",offer:"Offer",rejection:"Rejection",application_update:"Update",reply:"Reply",linkedin:"LinkedIn",other:"Other"};
function alerts(){const unread=S.notes.filter(n=>!n.read).length;
 $("#main").innerHTML=head("Alerts","Replies, interview invitations, application updates, new matches and follow-ups. The agent checks your Gmail every 30 minutes and searches for jobs every morning.")+
 `<div class="card"><button onclick="agentBtn('sync_inbox',this)">Check Gmail now</button><button class="g" onclick="agentBtn('search',this)">Search jobs now</button><button class="g" onclick="agentBtn('followups',this)">Check follow-ups now</button>${"Notification" in window&&Notification.permission!=="granted"?`<button class="g" onclick="Notification.requestPermission().then(()=>alerts())">Enable desktop notifications</button>`:""}
 ${S.status.gmail?"":S.status.gmail_ready===false?`<div class="note" style="margin:10px 0 0">Gmail is not connected, so replies and interview invitations are not detected automatically: when one arrives, update the status in Application Tracker. New matches, follow-ups and deadlines still appear here.</div>`:`<div class="note" style="margin:10px 0 0">Connect Gmail in Settings so the agent can spot replies and interview invitations. LinkedIn messages are tracked through LinkedIn's email notifications.</div>`}</div>
 <div class="card"><b>Notifications</b> ${unread?`<span class="pill">${unread} unread</span><button class="g" onclick="markRead(S.notes.filter(n=>!n.read).map(n=>n.id))">Mark all read</button>`:""}
 ${S.notes.slice(0,60).map(n=>`<div class="entry${n.read?"":" unread"}"><span class="pill${["rejection"].includes(n.kind)?" b":""}">${esc(n.kind.replace("_"," "))}</span><b>${esc(n.title||"")}</b> <small class="muted">${esc((n.created_at||"").slice(0,16).replace("T"," "))}</small>${n.body?`<div style="white-space:pre-wrap">${esc(n.body)}</div>`:""}<button class="g" onclick="openNote('${n.id}')">Open</button>${n.read?"":`<button class="g" onclick="markRead(['${n.id}'])">Mark read</button>`}</div>`).join("")||empty("bell","You're all caught up","New matches, deadlines, follow-ups and replies will appear here.")}</div>
 <div class="card" id="inbox"><b>Job emails</b>${S.inbox.map(m=>{const j=m.application_id&&S.jobs.find(x=>x.appId===m.application_id);return `<div class="entry"${window.openMsg===m.id?' style="background:var(--soft);border-radius:10px;padding:8px"':""}><span class="pill${m.category==="rejection"?" b":""}">${CAT[m.category]||m.category}</span><b>${esc(m.subject||"(no subject)")}</b><br><small class="muted">${esc(m.from_name||"")} &lt;${esc(m.from_email||"")}&gt; · ${esc((m.received_at||"").slice(0,16).replace("T"," "))}${j?` · ${esc(j.title)} at ${esc(j.company)}`:""}</small>
  <div>${esc(m.summary||m.snippet||"")}</div>${m.event_at?`<div><b>When:</b> ${esc(new Date(m.event_at).toLocaleString())}</div>`:""}
  ${m.category==="linkedin"?`<a href="https://www.linkedin.com/messaging/" target="_blank" rel="noopener"><button class="g">Open LinkedIn messages</button></a>`:`<button class="g" onclick="draftReply('${m.id}',this)">Draft reply</button>`}${m.handled?'<span class="pill">Handled</span>':`<button class="g" onclick="mHandled('${m.id}')">Mark handled</button>`}</div>`}).join("")||empty("mail","No job emails yet",S.status.gmail?"Replies and interview invitations from your Gmail will appear here.":"Connect Gmail in Settings to track replies automatically.")}</div>`;
 if(window.openMsg){const e=$("#inbox");e&&e.scrollIntoView();window.openMsg=null}}
async function agentBtn(action,b){await busyBtn(b,"Working…",async()=>{const r=await agentCall(action);
 toast(action==="search"?`Search: ${r.added} new jobs, ${r.good} strong matches.`:action==="sync_inbox"?(r.skipped?r.skipped:`Inbox: ${r.stored} new job email(s), ${r.status_updates} status update(s).`):`Follow-ups: ${r.drafted} draft(s), ${r.reminded} reminder(s).`);
 await loadAll();render();nav()})}
async function markRead(ids){if(!ids.length)return;await chk(sb.from("notifications").update({read:true}).in("id",ids));S.notes.forEach(n=>{if(ids.includes(n.id))n.read=true});nav();if(VIEWS[view]==="Alerts")alerts()}
function openNote(id){const n=S.notes.find(x=>x.id===id);markRead([id]);
 if(n.kind==="follow_up"&&S.outbox.some(o=>o.application_id===n.ref_id&&o.status==="draft")){OT="draft";return go("Outbox")}
 if(n.ref_table==="jobs"){sel=n.ref_id;return go(J(n.ref_id)?"Apply":"Find Jobs")}
 if(n.ref_table==="applications"){const j=S.jobs.find(x=>x.appId===n.ref_id);if(j){sel=j.id;return go("Apply")}return go("Application Tracker")}
 if(n.ref_table==="contacts")return go("Networking");if(n.ref_table==="inbox_messages")window.openMsg=n.ref_id;go("Alerts")}
async function mHandled(id){await chk(sb.from("inbox_messages").update({handled:true}).eq("id",id));S.inbox.find(x=>x.id===id).handled=true;alerts()}
async function draftReply(id,b){const m=S.inbox.find(x=>x.id===id),j=m.application_id&&S.jobs.find(x=>x.appId===m.application_id);
 await busyBtn(b,"Drafting…",async()=>{const r=await ai(`Draft the candidate's reply to this email. Professional, warm and brief (under 150 words). For an interview or test invitation, confirm interest and availability using placeholders such as [your available times] rather than inventing them. For a rejection, thank them and ask to be considered for future roles. Never invent facts. Sign with the candidate's name. JSON {"subject":"...","body":"..."}\nFROM: ${m.from_name} <${m.from_email}>\nSUBJECT: ${m.subject}\nEMAIL (excerpt): ${m.snippet}\nSUMMARY: ${m.summary}\n${j?jctx(j):""}\n${ctx()}`,null,true);
  if(!r||!r.body)return;const subj=/^re:/i.test(r.subject||"")?r.subject:"Re: "+(m.subject||"");
  const o=await chk(sb.from("outbox").insert({user_id:USER.id,kind:"reply",inbox_id:m.id,application_id:m.application_id,to_email:m.from_email,subject:subj.slice(0,300),body:r.body,thread_id:m.thread_id,in_reply_to:m.message_id}).select("*").single());
  S.outbox.unshift(o);OT="draft";toast("Reply drafted. Review it in the Outbox.");go("Outbox")})}
// Live alerts while the app is open: poll every 2 minutes, show a toast and (if allowed) a desktop notification.
let POLL=null;
function startPolling(){clearInterval(POLL);POLL=setInterval(async()=>{if(!USER)return;const last=S.notes[0]&&S.notes[0].created_at||new Date(Date.now()-864e5).toISOString();
 const {data}=await sb.from("notifications").select("*").gt("created_at",last).order("created_at",{ascending:false}).limit(20);
 if(data&&data.length){S.notes=data.concat(S.notes);nav();toast(data[0].title);if("Notification" in window&&Notification.permission==="granted"&&document.hidden)data.slice(0,3).forEach(n=>new Notification("HirePilot: "+n.title,{body:n.body||""}));if(VIEWS[view]==="Alerts")alerts()}},120000)}

// ======================= Settings: Gmail and agent =======================
async function gmailConnect(b){await busyBtn(b,"Opening Google…",async()=>{const r=await agentCall("gmail_connect");location.href=r.url})}
async function gmailDisconnect(b){if(!confirm("Disconnect Gmail? HirePilot will stop reading replies and cannot send emails until you reconnect."))return;await busyBtn(b,"Disconnecting…",async()=>{await agentCall("gmail_disconnect");S.status.gmail=null;settings()})}
function agentSettings(){const c=S.cfg,s=S.status;
 return `<div class="card"><b>Gmail</b><p class="sub" style="margin:4px 0 10px">Lets the agent send the emails you approve (applications, follow-ups, replies) and read job-related emails to track replies and interviews. Personal emails are never stored.</p>
 ${s.gmail?`<p>Connected as <b>${esc(s.gmail)}</b></p><button class="g" onclick="gmailDisconnect(this)">Disconnect</button>`:s.gmail_ready===false?`<div class="note">Gmail is optional and is not set up. Without it, emails open in your own mail app from the Outbox, and you update replies yourself in the Application Tracker. To add it later, see README step 3.</div>`:`<button onclick="gmailConnect(this)">Connect Gmail</button>`}</div>
 <div class="card"><b>Agent</b><label style="display:block;text-transform:none;margin:6px 0"><input type="checkbox" style="width:auto;margin:0 6px 0 0" ${c.agent_enabled?"checked":""} onchange="S.cfg.agent_enabled=this.checked;save()">Run the agent automatically (job search every morning, inbox every 30 minutes)</label>
 <div class="row"><div><label>Follow up after (days)</label><input type="number" min="2" max="60" value="${c.follow_up_days}" onchange="S.cfg.follow_up_days=Math.max(2,Math.min(60,+this.value||7));save()"></div><div><label>Max emails sent per day</label><input type="number" min="1" max="50" value="${c.daily_send_cap}" onchange="S.cfg.daily_send_cap=Math.max(1,Math.min(50,+this.value||15));save()"></div></div>
 <label style="display:block;text-transform:none"><input type="checkbox" style="width:auto;margin:0 6px 0 0" ${c.notify_email?"checked":""} onchange="S.cfg.notify_email=this.checked;save()">Email me a summary (sent from my Gmail to myself) at the email summary frequency set below</label>
 <p class="sub" style="margin-top:10px">Server status: AI ${s.ai?"ready ("+esc((s.ai_providers||[]).join(" → "))+")":"not set"} · Gmail ${s.gmail_ready?"ready":"not set"} · JSearch ${s.jsearch?"ready":"off"} · ReliefWeb ${s.reliefweb_api?"ready":"needs an app name"}</p></div>`}
