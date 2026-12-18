'use strict';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
})[c]);
const ST = LTC.STATUS;
const ORDER = ['conflict', 'check', 'gap', 'info', 'ok'];
const decisions = {yes:'发现成立', hold:'待技术确认', no:'不成立'};
const labels = {queue:'来图队列', read:'图纸识别', review:'审图工作区', report:'发给客户', rules:'审查口径'};
const fileTypes = {pdf:'工程图 PDF', stp:'数模 STEP', xlsx:'报价表 Excel'};
const checks = ['图号','版本与修订栏','零件名称','单位换算','毛坯余量','参考外形','孔径与公差带','重量','材料','表面处理','引用规范','标准件','一般公差','数模受控状态','几何统计','报价表字段','文件时间线'];
const ruleId = i => 'R' + String(i+1).padStart(2,'0');
const enabled = new Set(checks.map((_,i)=>ruleId(i)));
const isIssue = f => ['conflict','check','gap'].includes(f.status);
const active = job => job.findings.filter(f=>enabled.has(f.id));
const issues = job => active(job).filter(isIssue).sort((a,b)=>ORDER.indexOf(a.status)-ORDER.indexOf(b.status));
const recorded = (job, f) => {
  const d = job.review[f.id];
  return d?.status === 'yes' || (d?.status === 'no' && !!d.reason?.trim());
};
const jobs = DEMO.cases.map(c => ({
  id:c.id, name:c.name, story:c.story, files:{}, review:{}, findings:[], source:c,
  rfq:'RFQ-26-' + String(1200+Number(c.id.slice(1))), client:'客户 ' + 'ABC'[Number(c.id.slice(1))%3]
}));
let current = null, screen = 'queue', filter = 'all', selectedField = null, importCount = 0;
const S = {res:null, page:null, vp:null, sel:null, zoom:1, tab:'pdf', rot:{y:-.7,x:.5}};
const F = id => S.res.findings.find(f=>f.id===id);
let messageTimer;
function notice(text) {
  $('#message').textContent=text;
  $('#message').hidden=false;
  clearTimeout(messageTimer);
  messageTimer=setTimeout(()=>$('#message').hidden=true,3400);
}
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    notice('已复制');
  } catch {
    notice('请选中文字后手动复制');
  }
}
async function unpack(encoded) {
  const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
  const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
pdfjsLib.GlobalWorkerOptions.workerSrc='vendor/pdf.worker.min.js';
async function analyze(job) {
  const files=job.files;
  if(job.source) {
    await Promise.all(Object.entries(job.source.f).map(async ([key,data])=>{
      files[key]={name:job.id+'.'+key,bytes:await unpack(data)};
    }));
  }
  const notes = {};
  let D=null, St=null, Q=null;
  if(files.pdf) {
    const doc=await pdfjsLib.getDocument({data:files.pdf.bytes.slice(),isEvalSupported:false}).promise;
    job.pdf=doc;
    job.page=await doc.getPage(1);
    const viewport=job.page.getViewport({scale:1});
    const [tc,annots,meta]=await Promise.all([job.page.getTextContent(),job.page.getAnnotations(),doc.getMetadata().catch(()=>({}))]);
    D=LTC.parseDrawing({items:LTC.pdfItems(tc),annots,info:meta.info||{},page:{w:viewport.width,h:viewport.height}});
    if(!tc.items.length) throw Error('PDF 第一页没有可读取的文字层，请使用带文字层的工程图。');
    notes.pdf=`第 1 / ${doc.numPages} 页 · ${D.meta.items} 个文字块`;
  }
  if(files.stp) {
    St=LTC.parseStep(new TextDecoder('latin1').decode(files.stp.bytes));
    if(!St.stats.entities) throw Error('STEP 未识别到实体，请检查文件格式。');
    notes.stp=`${St.stats.entities.toLocaleString()} 个实体 · ${St.stats.faces} 个面`;
  }
  if(files.xlsx) {
    const wb=XLSX.read(files.xlsx.bytes,{type:'array'});
    const sheet=wb.SheetNames[0], ws=wb.Sheets[sheet];
    const range=XLSX.utils.decode_range(ws['!ref']||'A1');
    const rows=XLSX.utils.sheet_to_json(ws,{header:1,raw:true,defval:null,blankrows:true});
    Q=LTC.parseQuote({sheet,rows,origin:{r:range.s.r,c:range.s.c}}, D?.fields.pn?.v);
    if(!Q.ok) throw Error(Q.error || '无法识别报价表表头。');
    notes.xlsx=`${sheet} · 第 ${Q.row} 行 · ${Q.matched?'按图号匹配':'使用首行数据'}`;
  }
  job.res={D,S:St,Q,erp:LTC.erp(D,St,Q)};
  job.findings=LTC.check(D,St,Q,{});
  job.notes=notes;
  job.pn=D?.fields.pn?.v || St?.fields.pn?.v || Q?.fields.pn?.v || '图号待确认';
  job.rev=D?.fields.rev?.v || St?.fields.rev?.v || Q?.fields.rev?.v || '—';
  if(job.page) {
    const canvas=document.createElement('canvas');
    const vp=job.page.getViewport({scale:200/job.page.getViewport({scale:1}).width});
    canvas.width=Math.round(vp.width);
    canvas.height=Math.round(vp.height);
    await job.page.render({canvasContext:canvas.getContext('2d'),viewport:vp}).promise;
    job.thumb=canvas.toDataURL();
  }
  job.ready=true;
}
function summary(job) {
  if(job.error) return ['error','解析失败','需检查','red'];
  if(!job.ready) return ['loading','文件读取中','识别中','blue'];
  const list=issues(job);
  const {conflict,check,gap}=LTC.summarize(list);
  const status=list.some(f=>!recorded(job,f))?'open':'done';
  const held=list.some(f=>job.review[f.id]?.status==='hold');
  if(!active(job).length) return ['skipped','无适用检查','待补文件','amber'];
  const state=status==='open'?(held?'待技术确认':'待复核'):(list.length?'已复核':'无待办');
  const result=[conflict && conflict+' 项冲突',check && check+' 项需确认',gap && gap+' 项缺资料'].filter(Boolean).join(' · ') || '无异常项';
  return [status,result,state,conflict?'red':check||gap?'amber':'green'];
}
function renderQueue() {
  const data=jobs.map(job=>({job,info:summary(job)}));
  const matches={
    all:()=>true, conflict:r=>r.job.ready && issues(r.job).some(f=>f.status==='conflict'),
    open:r=>r.info[0]==='open', done:r=>r.info[0]==='done'
  };
  const counts=Object.fromEntries(Object.entries(matches).map(([key,fn])=>[key,data.filter(fn).length]));
  $('#stats').innerHTML=[['all','询价单总数',''],['conflict','存在冲突','red'],['open','待工程师复核','amber'],['done','已复核 / 无待办','green']]
    .map(([k,title,color])=>`<div class="stat ${color}"><b>${counts[k]}</b><span>${title}</span></div>`).join('');
  $('#filters').innerHTML=[['all','全部'],['conflict','有冲突'],['open','待复核'],['done','已完成']]
    .map(([key,title])=>`<button data-filter="${key}" aria-pressed="${filter===key}">${title}</button>`).join('');
  const query=$('#search').value.toLowerCase().trim();
  const shown=data.filter(matches[filter]).filter(({job:j})=>[j.name,j.pn,j.id,j.rfq,j.client].join(' ').toLowerCase().includes(query));
  const rank=r=>!r.job.source?-1:r.info[0]==='done'?4:matches.conflict(r)?0:r.info[0]==='open'?1:2;
  shown.sort((a,b)=>rank(a)-rank(b));
  $('#rows').innerHTML=shown.map(({job:j,info:[state,result,status,color]})=>{
    const pic=j.thumb?`<img src="${j.thumb}" alt="" width="64" height="46">`:esc(j.id);
    const detail=j.ready?`${esc(j.pn)} · Rev ${esc(j.rev)}`:esc(j.error || '解析中…');
    return `<button class="gridRow" data-job="${j.id}" ${!j.ready?'disabled':''}>
      <span class="thumb">${pic}</span><span><strong>${esc(j.id)} · ${esc(j.name)}</strong><small>${detail}</small></span>
      <span class="mono">${esc(j.rfq)}</span><span>${esc(j.client)}</span>
      <span class="severity ${color}"><i class="dot"></i>${esc(result)}</span>
      <span><span class="badge ${state==='done'?'green':state==='loading'?'blue':'amber'}">${status}</span></span>
      <span class="arrow">›</span></button>`;
  }).join('') || '<p class="empty">没有找到相符的来图。</p>';
  $('#total').textContent=`显示 ${shown.length} / ${jobs.length} 张来图`;
}
$('#search').oninput=renderQueue;
$('#filters').onclick=e=>{
  const btn=e.target.closest('[data-filter]');
  if(!btn) return;
  filter=btn.dataset.filter;
  renderQueue();
};
$('#rows').onclick=e=>{
  const row=e.target.closest('[data-job]');
  if(row) openJob(jobs.find(j=>j.id===row.dataset.job),'read');
};
function openJob(job,target) {
  if(!job?.ready) return notice('正在读取文件，请稍后再试。');
  if(current!==job) {
    current=job;
    S.sel=null;
    S.page=job.page || null;
    S.vp=S.page?.getViewport({scale:1});
    S.tab=Object.keys(fileTypes).find(k=>job.files[k]);
    S.rot={...VIEWS.iso};
    selectedField=null;
    $('#comparison').open=false;
  }
  go(target);
}
function refreshResult() {
  S.res={...current.res,findings:active(current)};
  if(!F(S.sel)) S.sel=issues(current)[0]?.id || S.res.findings[0]?.id;
}
function go(target) {
  const work=['read','review'].includes(target);
  if(work || target==='report'){
    if(!current) return openJob(jobs.find(j=>j.id==='C01'&&j.ready)||jobs.find(j=>j.ready),target);
    refreshResult();
  }
  screen=target;
  $$('.rail button').forEach(b=>{
    if(b.dataset.go===target) b.setAttribute('aria-current','page');
    else b.removeAttribute('aria-current');
  });
  $$('main > section').forEach(s=>s.hidden=s.id!==(work?'workspace':target));
  $('#mode').textContent=work||target==='report'?(current.source?'虚构样例':'本机文件'):'公开演示';
  $('#crumb').innerHTML=(work||target==='report'?`${esc(current.id)} · ${esc(current.pn)}　/　`:'')+`<b>${labels[target]}</b>`;
  if(target==='queue') renderQueue();
  if(target==='rules') renderRules();
  if(target==='report') renderReport();
  if(work) {
    $('#workspace').classList.toggle('reading',target==='read');
    $('#workTitle').textContent=labels[target];
    $('#story').textContent=current.story;
    $('#case').innerHTML=jobs.filter(j=>j.ready).map(j=>`<option value="${j.id}" ${j===current?'selected':''}>${j.id} · ${esc(j.name)}</option>`).join('');
    $('#back').textContent=target==='read'?'← 来图队列':'← 图纸识别';
    $('#next').textContent=target==='read'?'进入审图 →':'生成客户邮件和报告 →';
    $('#legend').innerHTML=target==='read'?'<span class="blue"><i class="dot"></i>识别区域</span>选择识别值可定位原文。':'<span class="red"><i class="dot"></i>不一致</span><span class="amber"><i class="dot"></i>需确认 / 缺资料</span><span class="green"><i class="dot"></i>已确认</span>';
    renderPipeline();
    $('#handoff').disabled=!current.source;
    $('#pathNote').textContent=current.source?'仅传模拟单号和判定状态。未解决的问题会阻止内部复核。':'本机导入文件不跨页面传递。';
    $('#compareOCR').textContent=current.source?'本页从 PDF 文字层读取图号 '+current.pn+'、版本 '+current.rev+'。历史千问视觉实验在这两项与模拟标注一致。这里只回放对照，不发起新请求。':'仅本机解析，不发送给模型。';
    renderCmp();
    renderStep();
    renderQuote();
    if(target==='read') renderFields();
    else renderReview();
    tab(S.tab);
    setZoom(1);
    drawPdf();
  }
  window.scrollTo(0,0);
}
$('#case').onchange=e=>{endTour();openJob(jobs.find(j=>j.id===e.target.value),screen);};
$('#back').onclick=()=>go(screen==='read'?'queue':'read');
$('#next').onclick=()=>go(screen==='read'?'review':'report');
function renderPipeline() {
  const items=issues(current);
  const count=items.filter(f=>recorded(current,f)).length;
  const files=Object.keys(current.files);
  const steps=[
    ['文件','blue','导入来图',files.map(k=>k.toUpperCase()).join(' · ')],
    ['识别','blue','提取字段','图号、版本、尺寸及材料'],
    ['规则','blue','交叉核对',`${enabled.size} 项检查已启用`],
    ['人工','green','工程师确认',`${count} / ${items.length} 项已复核`]
  ];
  $('#pipeline').innerHTML=steps.map(([type,color,name,text],i)=>{
    const done=i<3||(S.res.findings.length>0 && count===items.length);
    return `<div class="step ${i===(screen==='read'?1:3)?'current':''}">
      <span class="stageStatus ${done?'green':'amber'}">${done?'✓ 完成':'待复核'}</span>
      <span class="badge ${color}">${type}</span><b>${name}</b><small>${text}</small></div>`;
  }).join('');
}
function renderFields() {
  const D=S.res.D;
  const map={pn:'图号',rev:'版本',revLatest:'修订栏',title:'名称',unit:'单位',weight:'计算重量',finish:'表面处理',material:'材料',stamp:'发布戳',cage:'识别码',rough:'粗糙度',blockTol:'公差说明',tol1:'一般公差',tol2:'一般公差',tol3:'一般公差',scale:'比例',size:'幅面',sheet:'页码'};
  const fields=Object.entries(D?.fields||{}).filter(([,v])=>v?.boxes?.length && (v.raw!=null || v.v!=null)).map(([key,v])=>({
    type:map[key]||v.key||key, value:String(v.raw??v.v)+(key==='weight'?' '+(v.unit||''):''),boxes:v.boxes
  }));
  for(const d of D?.dims||[]) if(d.boxes?.length) fields.push({type:d.kind==='hole?'?'孔径':'公差尺寸',value:`${d.raw}  +${d.tp} / −${d.tm}`,boxes:d.boxes});
  $('#inspector').innerHTML=`<div class="panelTitle">识别结果<span>${fields.length} 个图纸字段</span></div>
    <div class="field fieldHeader"><span>#</span><span>识别值</span><span>类型</span></div>`+
    (fields.map((x,i)=>`<button class="field" data-field="${i}"><span class="mono">${i+1}</span><b>${esc(x.value)}</b><small>${esc(x.type)}</small></button>`).join('')||'<div class="empty">未提取到图纸字段。可在下方查看文件对照表。</div>');
  $('#inspector').onclick=e=>{
    const row=e.target.closest('[data-field]');
    if(!row) return;
    $$('.field').forEach(el=>el.classList.toggle('active',row===el));
    selectedField=fields[+row.dataset.field];
    drawMarks();
    locate({k:'pdf',b:JSON.stringify(selectedField.boxes)});
  };
  selectedField=null;
  $('#inspector').scrollTop=0;
}
function renderReview() {
  $('#inspector').onclick=null;
  const main=issues(current);
  const other=active(current).filter(f=>!isIssue(f));
  function item(f,index) {
    const d=current.review[f.id];
    const state=d?.status==='no' && !recorded(current,f)?'请补充依据':decisions[d?.status]||ST[f.status];
    return `<button class="issue s-${f.status} ${S.sel===f.id?'active':''}" data-f="${f.id}" aria-pressed="${S.sel===f.id}">
      <span class="number ${recorded(current,f)?'green':''}">${recorded(current,f)?'✓':index}</span>
      <span><b>${esc(f.topic)}</b><small>${state}</small></span></button>`;
  }
  const list=main.map((f,i)=>(f.status!==main[i-1]?.status?`<div class="groupTitle">${ST[f.status]}</div>`:'')+item(f,i+1)).join('');
  const expanded=$('#issues details')?.open || other.some(f=>f.id===S.sel);
  $('#issues').innerHTML=`<div class="panelTitle">审查发现<span>${main.filter(f=>recorded(current,f)).length} / ${main.length} 已复核</span></div>
    <div id="issueList">${list||'<div class="empty">暂无异常项</div>'}</div>`+
    (other.length?`<details ${expanded?'open':''}><summary>一致与提示（${other.length}）</summary>${other.map(f=>item(f,f.id.slice(1))).join('')}</details>`:'');
  const f=F(S.sel);
  if(!f) {$('#inspector').innerHTML='<p class="empty">没有适用的检查项，请导入更多文件或调整审查口径。</p>';return;}
  const d=current.review[f.id]||{};
  const values=(f.vals||[]).filter(x=>x.v!=null && x.v!=='');
  const refs=values.map(x=>`<div class="evidence"><span>${esc(x.s)}</span><b class="mono">${esc(x.v)}</b>${refBtn(x.ref)}</div>`).join('');
  const sources=[];
  if(pdfBoxesOf(f).length) sources.push('<button class="textButton" data-source="pdf">定位图纸 ↗</button>');
  if((f.holes || ['R05','R15'].includes(f.id)) && current.files.stp) sources.push('<button class="textButton" data-source="stp">查看数模 ↗</button>');
  if(['R05','R16'].includes(f.id) && current.files.xlsx) sources.push('<button class="textButton" data-source="xlsx">定位报价表 ↗</button>');
  $('#inspector').innerHTML=`<div class="detail">
    <span class="badge s-${f.status}">${ST[f.status]}</span>　<small class="mono">${f.id}</small>
    <h2>${esc(f.topic)}</h2><p>${esc(f.msg)}</p>
    ${refs?'<h3>核对依据</h3>'+refs:''}
    <div class="actions" style="margin-top:12px">${sources.join('')}</div>
    ${f.ask?`<div class="hint">${f.ask.to==='客户'?'建议问客户':'建议内部核对'} · ${esc(f.ask.zh)}</div>`:''}
    ${isIssue(f)?`<h3>工程师判定</h3><div class="decision">
      ${Object.entries(decisions).map(([key,title])=>`<button data-decision="${key}" class="${key==='yes'?'green':key==='hold'?'amber':'red'}" aria-pressed="${d.status===key}">${title}</button>`).join('')}
    </div>
    ${d.status==='yes'?`<label><input type="checkbox" id="askClient" ${d.ask?'checked':''}> 写进邮件正文（问客户）</label>`:''}
    ${d.status==='no'||d.status==='hold'?`<label>${d.status==='no'?'技术依据（必填）':'待确认事项（选填）'}<textarea rows="3" id="reason" placeholder="填写复核说明">${esc(d.reason||'')}</textarea></label>`:''}
    ${d.status?'<button class="textButton" data-decision="" style="margin-top:12px">撤销判定</button>':''}`:''}</div>`;
}
function setDecision(status) {
  const f=F(S.sel);
  const old=current.review[S.sel];
  if(status===old?.status) return;
  if(status) current.review[S.sel]={status,ask:status==='yes'&&f.ask?.to==='客户',reason:'',time:new Date().toLocaleTimeString('zh-CN')};
  else delete current.review[S.sel];
  renderReview();
  drawMarks();
  renderPipeline();
  $('#reason')?.focus();
}
$('#inspector').addEventListener('input',e=>{
  const d=current.review[S.sel];
  if(e.target.id==='askClient') d.ask=e.target.checked;
  if(e.target.id==='reason') {
    d.reason=e.target.value;
    const item=$('#issues .active small');
    if(item) item.textContent=d.status==='no'&&!d.reason.trim()?'请补充依据':decisions[d.status];
    const list=issues(current);
    $('#issues .panelTitle span').textContent=`${list.filter(f=>recorded(current,f)).length} / ${list.length} 已复核`;
    renderPipeline();
    drawMarks();
  }
});
function select(id,auto) {
  if(!F(id)) return;
  S.sel=id;
  if(screen!=='review') go('review');
  renderCmp();
  renderReview();
  $('#inspector').scrollTop=0;
  drawMarks();
  hlQuote();
  hlStep();
  if(!auto) return;
  const f=F(id);
  const boxes=pdfBoxesOf(f);
  const xl=f.vals?.find(x=>x.ref?.kind==='xlsx');
  const sp=f.vals?.find(x=>x.ref?.kind?.startsWith('step'));
  if(boxes.length) locate({k:'pdf',b:JSON.stringify(boxes)});
  else if(current.files.stp && (sp || ['R05','R07','R15'].includes(id))) locate({k:'stp',r:sp?.ref.ref});
  else if(xl) locate({k:'xlsx',c:xl.ref.cell});
  else if(current.files.xlsx && id==='R16') tab('xlsx');
}
document.addEventListener('click',e=>{
  const b=e.target.closest('button, tr[data-f]');
  if(!b) return;
  const d=b.dataset;
  if(d.go) { endTour();go(d.go); }
  if(d.f) select(d.f,true);
  if('decision' in d) setDecision(d.decision);
  if(d.source==='pdf') locate({k:'pdf',b:JSON.stringify(pdfBoxesOf(F(S.sel)))});
  else if(d.source) tab(d.source);
  if(d.k) locate(d);
  if('import' in d) showImport();
});

function worst(ids) {
  const fs = ids.map(F).filter(Boolean);
  return fs.sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))[0];
}
function renderCmp() {
  const { D, S: St, Q } = S.res;
  const df = (D && D.fields) || {}, sf = (St && St.fields) || {}, qf = (Q && Q.ok && Q.fields) || {};
  const v = (o) => (o && o.v != null && o.v !== '' ? o.v : null);
  const mm = (x) => (df.unit && df.unit.v === 'in' ? x * 25.4 : x);
  const ref = D ? D.refDims.filter((r) => St && St.sizeSorted && mm(r.v) >= 0.3 * St.sizeSorted[0]).map((r) => `(${r.raw})`) : [];
  const w = df.weight;
  const wkg = w && w.unit ? w.v * (w.unit === 'lb' ? 0.45359237 : w.unit === 'g' ? 0.001 : 1) : null;
  const rows = [
    ['图号', v(df.pn), v(sf.pn), (v(qf.pn) ?? '—') + (v(qf.dwg) && v(qf.dwg) !== v(qf.pn) ? ' / 图纸号 ' + v(qf.dwg) : ''), ['R01']],
    ['版本', [v(df.rev), df.revLatest && df.revLatest.v !== v(df.rev) ? '修订栏 ' + df.revLatest.v : null].filter(Boolean).join(' · ') || null, St ? (v(sf.rev) || '（无）') : null, v(qf.rev), ['R02']],
    ['名称', v(df.title), v(sf.name), null, ['R03']],
    ['单位', df.unit ? (df.unit.v === 'in' ? '英寸' : '毫米') : null, sf.unit && sf.unit.v ? (sf.unit.v === 'in' ? '英寸' : sf.unit.v === 'mm' ? '毫米' : sf.unit.v) : null, Q && Q.ok ? 'mm / kg（模板约定）' : null, ['R04']],
    ['外形', ref.length ? '参考 ' + ref.join(' ') : null, St && St.sizeSorted ? St.sizeSorted.map((x) => x.toFixed(1)).join(' × ') + ' mm' : null, v(qf.L) ? `毛坯 ${v(qf.L)} × ${v(qf.W)} × ${v(qf.T)} mm` : null, ['R05', 'R06']],
    ['孔径', D ? D.dims.filter((d) => d.kind === 'hole?').length + ' 处带上下偏差' : null, St ? St.cyl.length + ' 种圆柱直径' : null, null, ['R07']],
    ['重量', w ? `${w.raw} ${w.unit || '?'}${wkg ? ' ≈ ' + (wkg * 1000).toFixed(1) + ' g' : ''}` : null, null, v(qf.netw) != null ? `${v(qf.netw)} kg` : null, ['R08']],
    ['材料', df.material ? df.material.v : null, null, v(qf.matl), ['R09']],
    ['表面处理', v(df.finish), null, v(qf.finish), ['R10']],
    ['标准件', D && D.hardware.length ? D.hardware.map((h) => h.code).join('、') : (D ? '无' : null), null, Q && Q.ok ? (Q.std.length ? Q.std.map((s) => s.name).join('、') : '（空）') : null, ['R12']],
    ['受控状态', df.stamp ? df.stamp.raw : null, sf.status ? sf.status.v : null, null, ['R14']],
  ];
  $('#cmp tbody').innerHTML = rows.map(([k, a, b, c, ids]) => {
    const f = worst(ids);
    const s = f ? f.status : 'info';
    return `<tr data-f="${esc(f ? f.id : '')}" class="${f && S.sel === f.id ? 'sel' : ''}"><th><span class="dot s-${s}" title="${esc(ST[s])}"></span>${esc(k)}</th>` +
      [a, b, c].map((x, i) => `<td data-l="${['图纸', '数模', '报价表'][i]}">${x == null ? '<span class="na">—</span>' : `<span class="${/^[\x20-\x7e×≈]*$/.test(x) ? 'mono' : ''}">${esc(x)}</span>`}</td>`).join('') + '</tr>';
  }).join('');
}
function refBtn(r) {
  if (!r) return '';
  if (r.kind === 'pdf' && r.boxes && r.boxes.length) return `<button class="loc" data-k="pdf" data-b='${esc(JSON.stringify(r.boxes))}'>看图</button>`;
  if (r.kind === 'xlsx') return `<button class="loc" data-k="xlsx" data-c="${esc(r.cell)}">${esc(r.cell)}</button>`;
  if (r.kind === 'step' || r.kind === 'step3d') return `<button class="loc" data-k="stp" data-r="${esc(r.ref || '')}">${esc(r.ref || '数模')}</button>`;
  return '';
}

function pdfGroupsOf(f) {
  const D = S.res.D;
  const g = [];
  (f.vals || []).forEach((x) => { if (x.ref && x.ref.kind === 'pdf' && x.ref.boxes && x.ref.boxes.length) g.push(x.ref.boxes); });
  if (f.holes) { const bad = f.holes.filter((h) => h.res !== 'ok'); (bad.length ? bad : f.holes).forEach((h) => h.boxes && h.boxes.length && g.push(h.boxes)); }
  if (D && (f.id === 'R12' || f.id === 'R11')) {
    const ns = new Set();
    if (f.id === 'R12') D.hardware.forEach((h) => ns.add(h.ctx));
    else (f.specs || []).filter((s) => !s.public).forEach((s) => s.ctx.forEach((c) => ns.add(c)));
    D.notes.filter((n) => ns.has('注' + n.n)).forEach((n) => g.push(n.boxes));
  }
  if (D && f.id === 'R13' && D.fields.blockTol) g.push(D.fields.blockTol.boxes);
  return g;
}
const pdfBoxesOf = (f) => pdfGroupsOf(f).flat();

function tab(t) {
  S.tab=t;
  $$('.tabs [role=tab]').forEach(b=>{
    b.setAttribute('aria-selected',b.dataset.t===t);
    b.disabled=!current.files[b.dataset.t];
  });
  $$('.pane').forEach(p=>p.classList.toggle('on',p.id==='p-'+t));
  $('#zm').hidden=t!=='pdf';
  $('#fileInfo').textContent=[current.files[t]?.name,current.notes[t]].filter(Boolean).join(' · ');
  if(t==='stp') drawWire();
  if(t==='pdf') setZoom(S.zoom);
}
$$('.tabs [role=tab]').forEach(b=>b.onclick=()=>tab(b.dataset.t));
function setZoom(z) {
  S.zoom=Math.max(1,Math.min(8,z));
  if(!S.vp || !$('#pw').clientWidth) return;
  const pw=$('#pw');
  const scale=Math.min((pw.clientWidth-24)/S.vp.width,(pw.clientHeight-24)/S.vp.height);
  $('#stage').style.width=Math.max(1,scale*S.vp.width*S.zoom)+'px';
  $('#fit').textContent=S.zoom===1?'全图':Math.round(S.zoom*100)+'%';
  if(S.zoom===1) pw.scrollTo(0,0);
}
$('#zm').onclick=e=>{
  const action=e.target.closest('button')?.dataset.zoom;
  if(!action) return;
  const pw=$('#pw'), stage=$('#stage');
  const x=(pw.scrollLeft+pw.clientWidth/2-stage.offsetLeft)/stage.offsetWidth;
  const y=(pw.scrollTop+pw.clientHeight/2-stage.offsetTop)/stage.offsetHeight;
  setZoom(action==='fit'?1:S.zoom*(action==='in'?1.35:1/1.35));
  if(S.zoom>1) pw.scrollTo(stage.offsetLeft+x*stage.offsetWidth-pw.clientWidth/2,stage.offsetTop+y*stage.offsetHeight-pw.clientHeight/2);
};
new ResizeObserver(()=>setZoom(S.zoom)).observe($('#pw'));
function locate(d) {
  tab(d.k);
  if(d.k==='pdf' && S.vp) {
    const boxes=JSON.parse(d.b);
    if(!boxes.length) return;
    const [x,y,w,h]=boxes[0];
    const pw=$('#pw'), stage=$('#stage');
    setZoom(Math.min(6,Math.max(2.4,.52*S.vp.width/Math.max(1,w))));
    pw.scrollTo(stage.offsetLeft+(x+w/2)/S.vp.width*stage.offsetWidth-pw.clientWidth/2,
      stage.offsetTop+(1-(y+h/2)/S.vp.height)*stage.offsetHeight-pw.clientHeight/2);
  }
  if(d.k==='stp') {
    hlStep(d.r);
    if(d.r) $('#skv .hl')?.scrollIntoView({block:'nearest'});
  }
  if(d.k==='xlsx') hlQuote(d.c);
  if(window.innerWidth<=860) $('#view').scrollIntoView({block:'start'});
}
let renderTask=null;
async function drawPdf() {
  const cv=$('#pc');
  if(renderTask) renderTask.cancel();
  $('#ov').replaceChildren();
  if(!S.page) { cv.width=0;cv.height=0;return; }
  const vp=S.page.getViewport({scale:2600/S.vp.width});
  cv.width=Math.round(vp.width);
  cv.height=Math.round(vp.height);
  setZoom(S.zoom);
  renderTask=S.page.render({canvasContext:cv.getContext('2d'),viewport:vp});
  try { await renderTask.promise; drawMarks(); }
  catch(error) { if(error.name!=='RenderingCancelledException') notice('图纸预览失败，请重新导入。'); }
}
function pct([x,y,w,h]) {
  return `left:${100*x/S.vp.width}%;top:${100*(1-(y+h)/S.vp.height)}%;width:${100*w/S.vp.width}%;height:${100*h/S.vp.height}%`;
}
function drawMarks() {
  const D=S.res?.D;
  if(!D || !S.vp) return;
  if(screen==='read') {
    const seen=new Set();
    const boxes=[...Object.values(D.fields),...D.dims].flatMap(f=>f?.boxes||[]);
    const selected=new Set((selectedField?.boxes||[]).map(b=>b.join()));
    $('#ov').innerHTML=boxes.map(b=>{
      if(seen.has(b.join())) return '';
      seen.add(b.join());
      return `<span class="bx ${selected.has(b.join())?'sel':''}" style="${pct(b)}"></span>`;
    }).join('');
    return;
  }
  const list=issues(current);
  const chosen=F(S.sel);
  if(chosen&&!isIssue(chosen)) list.push(chosen);
  const used=new Set();
  $('#ov').innerHTML=list.map((f,i)=>{
    const label=isIssue(f)?i+1:f.id;
    const color=recorded(current,f)?'green':'s-'+f.status;
    return pdfGroupsOf(f).map(group=>{
      if(!group?.length) return '';
      const x=Math.min(...group.map(b=>b[0])), y=Math.min(...group.map(b=>b[1]));
      const w=Math.max(...group.map(b=>b[0]+b[2]))-x;
      const h=Math.max(...group.map(b=>b[1]+b[3]))-y;
      const key=[x,y,w,h,f.id].join();
      if(used.has(key)) return '';
      used.add(key);
      const title=esc(label+' · '+f.topic);
      return `<button class="mk ${color} ${S.sel===f.id?'sel':''}" style="${pct([x,y,w,h])}" data-f="${f.id}" title="${title}" aria-label="${title}"><span class="tag ${(y+h)/S.vp.height>.91?'below':''}">${label}</span></button>`;
    }).join('');
  }).join('');
}
function showImport() {
  staged={};
  $('#fin').value='';
  $('#importError').textContent='';
  listFiles();
  $('#importDialog').showModal();
}
let staged={};
function listFiles(){
  $('#pending').innerHTML=Object.entries(staged).map(([k,file])=>`<div><span>${esc(file.name)}</span><button data-remove="${k}" class="textButton">移除</button></div>`).join('');
  $('#importNow').disabled=!Object.keys(staged).length;
}
function stageFiles(files) {
  const errors=[];
  for(const f of files){
    const ext=f.name.split('.').pop().toLowerCase();
    const k={pdf:'pdf',step:'stp',stp:'stp',xlsx:'xlsx',xls:'xlsx'}[ext];
    if(!Object.hasOwn(fileTypes,k)) errors.push('暂不支持 '+f.name);
    else if(staged[k]) errors.push(fileTypes[k]+' 已选，请先移除再替换。');
    else staged[k]=f;
  }
  $('#importError').textContent=errors.join(' ');
  listFiles();
}
$('#pending').onclick=e=>{
  if(e.target.dataset.remove){
    delete staged[e.target.dataset.remove];
    $('#importError').textContent='';
    listFiles();
  }
};
$('#pickf').onclick=()=>$('#fin').click();
$('#fin').onchange=e=>{stageFiles(e.target.files);e.target.value='';};
const drop=$('#drop');
drop.ondragover=e=>{e.preventDefault();drop.classList.add('hot');};
drop.ondragleave=()=>drop.classList.remove('hot');
drop.ondrop=e=>{e.preventDefault();drop.classList.remove('hot');stageFiles(e.dataTransfer.files);};
$('#importNow').onclick=async()=>{
  const btn=$('#importNow');
  const modal=$('#importDialog');
  btn.disabled=true;
  btn.textContent='正在识别…';
  modal.inert=true;
  const files={};
  const job={files,review:{},id:'L'+String(importCount+1).padStart(2,'0'),client:'本机导入',rfq:'本机文件'};
  try {
    for(const [key,file] of Object.entries(staged)) files[key]={name:file.name,bytes:new Uint8Array(await file.arrayBuffer())};
    await analyze(job);
    if(!modal.open) {job.pdf?.destroy();return;}
    job.name=job.res.D?.fields.title?.v || Object.values(files)[0].name;
    job.story='本机文件 · 已读取 '+Object.keys(files).map(k=>fileTypes[k]).join('、')+'。刷新页面后清除。';
    importCount++;
    jobs.unshift(job);
    filter='all';
    $('#search').value='';
    modal.close();
    staged={};
    endTour();
    openJob(job,'read');
  } catch(error) {
    job.pdf?.destroy();
    $('#importError').textContent='识别失败，请检查文件。'+error.message;
  } finally {
    modal.inert=false;
    btn.textContent='开始识别';
    btn.disabled=false;
  }
};

function renderStep() {
  const St = S.res.S;
  if (!St) { $('#skv').innerHTML = '<div class="empty">还没有 STEP 数模</div>'; $('#holes').innerHTML = ''; $('#wfs').textContent = ''; return; }
  const f = St.fields;
  const u = f.unit && f.unit.v;
  const rows = [
    ['图号', f.pn && f.pn.v, f.pn && f.pn.ref], ['名称', f.name && f.name.v, f.name && f.name.ref], ['版本', f.rev ? (f.rev.v || '（空）') : '（无此实体）', f.rev && f.rev.ref],
    ['审批状态', f.status && f.status.v, f.status && f.status.ref], ['长度单位', u, f.unit && f.unit.ref],
    ['建模精度', f.uncertainty ? `${f.uncertainty.v} ${u}${u !== 'mm' ? ` = ${f.uncertainty.mm.toPrecision(2)} mm` : ''}` : null, f.uncertainty && f.uncertainty.ref],
    ['格式', f.schema ? `${f.schema.ap} · ${f.schema.v}` : null], ['导出软件', f.system && f.system.v], ['导出时间', f.stamp && f.stamp.v],
    ['文件名', f.fileName ? f.fileName.v + (f.fileName.hasPath ? '（原路径已隐藏）' : '') : null],
    ['几何', `${St.stats.faces} 面 · ${St.stats.edges} 边 · ${St.stats.vertices} 顶点`], ['实体数', St.stats.entities.toLocaleString()],
  ];
  $('#skv').innerHTML = rows.filter((r) => r[1] != null).map(([k, v, r]) => `<div data-r="${esc(r || '')}"><span>${esc(k)}${r ? ` <span class="mono">${esc(r)}</span>` : ''}</span><span class="mono">${esc(v)}</span></div>`).join('');
  const sz = St.sizeSorted;
  $('#wfs').innerHTML = sz ? `外形 ${St.bbox.size.map((x) => x.toFixed(1)).join(' × ')} mm<br>线框 ${St.wire.n.toLocaleString()} 段` : '';
  const R7 = current.findings.find(f=>f.id==='R07');
  const hs = (R7 && R7.holes) || [];
  $('#holes').innerHTML = hs.length ? `<thead><tr><th>图纸标注</th><th>名义 mm</th><th>公差带 mm</th><th>数模 Ø mm</th><th>结果</th></tr></thead><tbody>` + hs.map((h) =>
    `<tr><td class="mono">${h.count > 1 ? h.count + 'X ' : ''}${esc(h.raw)} <span style="color:var(--mute)">+${h.tp}/−${h.tm}</span></td><td class="mono">${h.nom.toFixed(3)}</td><td class="mono">${h.lo.toFixed(3)}–${h.hi.toFixed(3)}</td><td class="mono">${h.hit ? h.hit.d.toFixed(3) + ` <span style="color:var(--mute)">(${h.hit.faces} 面)</span>` : h.near.length ? h.near.map((n) => n.d.toFixed(3)).join(' / ') : '—'}</td><td class="${h.res === 'ok' ? 'yes' : 'no'}">${h.res === 'ok' ? '找到' : h.res === 'bad' ? '超差' : '没找到'}</td></tr>`).join('') + '</tbody>'
    : '<tbody><tr><td>图上没有带上下偏差的直径。</td></tr></tbody>';
  hlStep();
}
function hlStep(ref) {
  const f = S.sel && F(S.sel);
  const refs = new Set();
  if (ref) refs.add(ref);
  if (f) (f.vals || []).forEach((x) => x.ref && x.ref.ref && refs.add(x.ref.ref));
  const c = f ? getComputedStyle(document.querySelector('.s-' + f.status) || document.body).getPropertyValue('--c') : '';
  $$('#skv > div').forEach((d) => { const on = d.dataset.r && refs.has(d.dataset.r); d.classList.toggle('hl', !!on); if (on && c) d.style.setProperty('--c', c); });
}
const VIEWS = { iso: { y: -0.7, x: 0.5 }, top: { y: 0, x: Math.PI / 2 }, front: { y: 0, x: 0 }, side: { y: -Math.PI / 2, x: 0 } };
$$('.wfb button').forEach((b) => b.addEventListener('click', () => { S.rot = { ...VIEWS[b.dataset.v] }; drawWire(); }));
function drawWire() {
  const cv = $('#wc');
  const St = S.res && S.res.S;
  const W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  const dpr = window.devicePixelRatio || 1;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  if (!St || !St.wire.n) return;
  const p = St.wire.pos, sz = St.bbox.size;
  const diag = Math.hypot(...sz) || 1;
  const k = (0.86 * Math.min(W, H)) / diag;
  const cy = Math.cos(S.rot.y), sy = Math.sin(S.rot.y), cp = Math.cos(S.rot.x), sp = Math.sin(S.rot.x);
  // 最长边当 X、最短边当 Z（朝上）
  const ord = [0, 1, 2].sort((a, b) => sz[b] - sz[a]);
  g.strokeStyle = '#d4e6fe';
  g.globalAlpha = 0.8; g.lineWidth = 0.8;
  g.beginPath();
  for (let i = 0; i < p.length; i += 3) {
    const X = p[i + ord[0]], Y = p[i + ord[1]], Z = p[i + ord[2]];
    const x1 = X * cy - Y * sy, y1 = X * sy + Y * cy;
    const z2 = y1 * sp + Z * cp;
    const px = W / 2 + x1 * k, py = H / 2 - z2 * k;
    if ((i / 3) % 2 === 0) g.moveTo(px, py); else g.lineTo(px, py);
  }
  g.stroke();
}
{
  const wf = $('#wf');
  let drag = null;
  wf.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, r: { ...S.rot } }; wf.setPointerCapture(e.pointerId); wf.style.cursor = 'grabbing'; });
  wf.addEventListener('pointermove', (e) => { if (!drag) return; S.rot.y = drag.r.y + (e.clientX - drag.x) * 0.01; S.rot.x = Math.max(-1.57, Math.min(1.57, drag.r.x + (e.clientY - drag.y) * 0.01)); drawWire(); });
  wf.addEventListener('pointerup', () => { drag = null; wf.style.cursor = ''; });
  const ro = new ResizeObserver(() => { drawWire(); });
  ro.observe(wf);
}

/* ---------- 报价表 ---------- */
function renderQuote() {
  const Q = S.res.Q;
  if (!Q) { $('#qkv').innerHTML = '<div class="empty">还没有报价表</div>'; return; }
  if (!Q.ok) { $('#qkv').innerHTML = `<div class="empty">${esc(Q.error)}</div>`; return; }
  const names = { customer: '客户代码', seq: '序号', pn: '产品号', rev: '版本', dwg: '图纸号', qty: '项目数量', annual: '年用量', moq: '最小起订量', matl: '材料', finish: '表面处理', netw: '成品净重', L: '毛坯长', W: '毛坯宽', T: '毛坯厚', density: '材料比重', util: '利用率', blankw: '毛坯重量', price: '报出单价' };
  const rows = Object.entries(Q.fields).map(([k, x]) => [names[k] || k, x.cell, x.v]);
  Q.std.forEach((s, i) => rows.push(['标准件' + (i + 1), s.cell, `${s.name} ×${s.qty ?? '?'}`]));
  $('#qkv').innerHTML = `<p class="pcap" style="margin:0 0 4px">第 ${Q.headerRow} 行是表头；核对用第 ${Q.row} 行${Q.matched ? '（按图号匹配）' : ''}。表里共 ${Q.rows.length} 个零件：${Q.rows.map((r) => esc(r.pn)).join('、')}</p>` +
    rows.map(([k, c, v]) => `<div data-c="${esc(c)}"><span>${esc(k)} <span class="mono">${esc(c)}</span></span><span class="mono">${v == null ? '<span class="na">（空）</span>' : esc(v)}</span></div>`).join('');
  hlQuote();
}
function hlQuote(cell) {
  const f = S.sel && F(S.sel);
  const cs = new Set();
  if (cell) cs.add(cell);
  if (f) (f.vals || []).forEach((x) => x.ref && x.ref.kind === 'xlsx' && cs.add(x.ref.cell));
  if (f && f.id === 'R16') $$('#qkv > div').forEach((d) => { if (d.querySelector('.na')) cs.add(d.dataset.c); });
  if (f && f.id === 'R05') ['L', 'W', 'T'].forEach((k) => S.res.Q && S.res.Q.ok && S.res.Q.fields[k] && cs.add(S.res.Q.fields[k].cell));
  $$('#qkv > div').forEach((d) => d.classList.toggle('hl', cs.has(d.dataset.c)));
  const first = $$('#qkv > div.hl')[0];
  if (cell && first) first.scrollIntoView({ block: 'nearest' });
}


function renderReport(reset=false) {
  const list=issues(current);
  const accepted=list.filter(f=>current.review[f.id]?.status==='yes');
  const ask=accepted.filter(f=>current.review[f.id].ask);
  const waiting=list.filter(f=>!recorded(current,f));
  const internal=list.filter(f=>current.review[f.id]?.status==='hold' || (current.review[f.id]?.status==='yes'&&!current.review[f.id]?.ask) || (!recorded(current,f)&&f.ask?.to==='内部'));
  const cn=$('#language').value==='zh';
  const id=String(current.pn)+' · Rev '+current.rev;
  const sample=current.source?'演示样例 · ':'本机文件 · ';
  $('#reportInfo').textContent=sample+id+'　仅将已确认且勾选“问客户”的条目写入邮件。';
  $('#reportCount').textContent=`${accepted.length} 项成立，${ask.length} 项写入邮件，${waiting.length} 项待复核。`;
  const queries=ask.map((f,i)=>{
    const en=f.ask?.to==='客户'?f.ask.en:null;
    const zh=f.ask?.to==='客户'?f.ask.zh:null;
    const question=cn?(zh||'请核对以下差异并确认适用要求。'+f.msg):(en||'Please confirm the governing requirement for '+f.id+' in the attached review report.');
    return (i+1)+'. '+question;
  });
  const key=$('#language').value+':'+ask.map(f=>f.id).join(',');
  const draft=current.drafts??=new Map();
  if(reset || !draft.has(key)) draft.set(key,{
    subject:cn?id+' 报价前技术确认':'Technical questions before quotation — '+id,
    body:ask.length?[cn?'您好，':'Hello,',cn?'报价前，请帮忙确认以下问题。':'Before we quote '+id+', could you clarify the following?',...queries,cn?'谢谢！':'Thank you.'].join('\n\n'):''
  });
  const saved=draft.get(key);
  const body=$('#mailBody'),subject=$('#subject');
  body.value=saved.body;
  subject.value=saved.subject;
  body.placeholder='请先在审图工作区确认发现，并勾选“写进邮件正文”。';
  const update=()=>{
    saved.body=body.value;
    saved.subject=subject.value;
    const empty=!saved.body.trim();
    $('#copyMail').disabled=empty;
    $('#compose').setAttribute('aria-disabled',String(empty));
    if(empty) $('#compose').removeAttribute('href');
    else $('#compose').href='mailto:?subject='+encodeURIComponent(subject.value)+'&body='+encodeURIComponent(body.value);
  };
  body.oninput=subject.oninput=update;
  update();
  $('#audit').innerHTML=list.map(f=>{
    const d=current.review[f.id];
    const status=d?.status==='no'&&!recorded(current,f)?'技术依据待补充':decisions[d?.status]||'待复核';
    return `<div class="auditLine"><b>${f.id} · ${esc(f.topic)}</b>　${status}${d?.ask?' · 问客户':''}<small>${esc(d?.time)} ${esc(d?.reason)}</small><button class="textButton" data-f="${f.id}">查看依据</button></div>`;
  }).join('')||'<p>无待复核项</p>';
  $('#internal').innerHTML=internal.map(f=>`<div class="auditLine">${f.id} · ${esc(f.topic)}<p>${esc(current.review[f.id]?.reason||f.ask?.zh||f.msg)}</p></div>`).join('')||'<p>暂无内部问题</p>';
  $('#paper').innerHTML=`<h2>报价前审图报告</h2><p>${sample}${esc(id)} · ${esc(current.rfq)}</p>
    <p>启用 ${enabled.size} 项检查 · 已确认 ${accepted.length} 项发现${waiting.length?' · 复核中（草稿）':''}</p>`+
    (accepted.map(f=>`<div class="paperItem"><h3>${f.id} · ${esc(f.topic)}</h3><p>${esc(f.msg)}</p>${(f.vals||[]).filter(x=>x.v!=null&&x.v!=='').map(x=>`<small>${esc(x.s)} ${esc(x.ref?.cell||x.ref?.ref)}　${esc(x.v)}</small>`).join('')}</div>`).join('')||'<p class="empty">尚无确认成立的发现。</p>');
  $('#print').disabled=!accepted.length;
  if(current.page && accepted.length) renderReportDrawing(current,accepted);
  $('#erp').innerHTML=current.res.erp.map(r=>`<tr><th>${esc(r.k)}</th><td>${esc(r.v??'—')}</td><td>${esc(r.s)}</td></tr>`).join('');
}
async function renderReportDrawing(job, accepted) {
  const canvas=document.createElement('canvas');
  const ctx=canvas.getContext('2d');
  const scale=1600/S.vp.width;
  const viewport=job.page.getViewport({scale});
  canvas.width=Math.round(viewport.width);
  canvas.height=Math.round(viewport.height);
  canvas.setAttribute('aria-label','图纸上的复核位置');
  $('#paper').querySelector(':scope > p:last-of-type')?.after(canvas);
  try {
    await job.page.render({canvasContext:ctx,viewport}).promise;
    if(!canvas.isConnected) return;
    ctx.strokeStyle='#d13440';
    ctx.fillStyle='#d13440';
    ctx.lineWidth=3;
    ctx.font='bold 18px monospace';
    for(const f of accepted) {
      for(const [x,y,w,h] of pdfBoxesOf(f)) {
        const left=x*scale, top=viewport.height-(y+h)*scale;
        ctx.strokeRect(left-3,top-3,w*scale+6,h*scale+6);
        ctx.fillText(f.id,left,Math.max(20,top-8));
      }
    }
  } catch {
    canvas.remove();
    notice('报告图纸加载失败，已保留文字依据。');
  }
}
$('#language').onchange=()=>renderReport();
$('#resetMail').onclick=()=>renderReport(true);
$('#copyMail').onclick=()=>copyText($('#mailBody').value);
$('#copyErp').onclick=()=>copyText(current.res.erp.map(r=>[r.k,r.v??'',r.s].join('\t')).join('\n'));
$('#print').onclick=()=>window.print();

function renderRules(){
  $('#checks').innerHTML=checks.map((title,i)=>{
    const id=ruleId(i);
    return `<label class="checkRow"><span><small class="mono">${id}</small>　${title}</span><input type="checkbox" role="switch" value="${id}" ${enabled.has(id)?'checked':''}></label>`;
  }).join('');
  $('#enabledCount').textContent=enabled.size+' / '+checks.length+' 已启用';
}
$('#checks').onchange=e=>{
  const input=e.target;
  if(!input.checked && enabled.size===1){
    input.checked=true;
    return notice('请至少保留一项检查');
  }
  if(input.checked) enabled.add(input.value);
  else enabled.delete(input.value);
  $('#enabledCount').textContent=enabled.size+' / '+checks.length+' 已启用';
};
$('#resetRules').onclick=()=>{
  checks.forEach((_,i)=>enabled.add(ruleId(i)));
  renderRules();
};
const scores=EVAL.cases;
$('#metrics').innerHTML=[[scores.caught,scores.planted,'问题检出'],[scores.agree,scores.total,'判定一致'],[scores.fieldOk,scores.fieldN,'字段正确']].map(([value,total,name])=>`<div><b>${value}/${total}</b><small>${name}</small></div>`).join('');
$('#evaluation').innerHTML=scores.list.map(r=>`<tr><th>${r.id}</th><td>${esc(r.name)}</td><td>${esc(r.got)}</td></tr>`).join('');
const tourSteps=[
  ['queue','来图按冲突优先排列。以 C01 为例，检查客户发来的版本是否一致。'],
  ['read','点击右侧的“版本”，核对图纸标题栏。底部可以展开三份文件的对照表。'],
  ['review','图纸已升到 D 版，数模和报价表仍为 C 版。点击右侧依据，可回到原文件。'],
  ['review','在右侧判定“发现成立”，勾选“写进邮件正文”。若还需讨论，可先标记“待技术确认”。'],
  ['report','邮件只收录勾选的问题。技术依据留在报告里，内部记录单独查看。'],
  ['rules','调整检查范围后，回到队列即可查看结果。演示评测始终使用全部 17 项规则。']
];
let tourIndex=-1;
function showStep(index) {
  if(index>=tourSteps.length){endTour();go('queue');return;}
  const example=jobs.find(j=>j.id==='C01');
  if(!example.ready) return notice('示例正在加载，请稍后再试。');
  if(!enabled.has('R02')) return notice('请先在审查口径中开启“版本与修订栏”。');
  tourIndex=index;
  const [target,text]=tourSteps[index];
  $('#tour').hidden=false;
  document.body.classList.add('guided');
  $('#tourStep').textContent=(index+1)+' / '+tourSteps.length;
  $('#caption').textContent=text;
  $('#prevStep').disabled=!index;
  $('#nextStep').textContent=index===tourSteps.length-1?'完成':'→';
  if(index===0){filter='all';$('#search').value='';}
  openJob(example,target);
  if(index===2) select('R02',true);
  if(index===3) $('#inspector').scrollIntoView({block:'center'});
}
function endTour(){
  tourIndex=-1;
  $('#tour').hidden=true;
  document.body.classList.remove('guided');
}
$('#tourStart').onclick=()=>tourIndex<0?showStep(0):endTour();
$('#nextStep').onclick=()=>showStep(tourIndex+1);
$('#prevStep').onclick=()=>showStep(Math.max(0,tourIndex-1));
$('#endTour').onclick=endTour;
document.addEventListener('keydown',e=>{
  if(tourIndex<0 || e.target.matches('input,textarea,select') || $('#importDialog').open) return;
  if(e.key==='Escape') endTour();
  if(e.key==='ArrowLeft'&&tourIndex>0) showStep(tourIndex-1);
  if(e.key==='ArrowRight') showStep(tourIndex+1);
});
async function start() {
  renderQueue();
  for(const job of jobs.slice().sort((a,b)=>Number(b.id==='C01')-Number(a.id==='C01'))){
    try {
      await analyze(job);
    } catch(error) {
      job.error=error.message;
      console.error(job.id,error);
    }
    if(screen==='queue') renderQueue();
    if(job.ready&&location.hash==='#'+job.id&&screen==='queue')openJob(job,'review');
    if(['read','review'].includes(screen)&&job.ready&&!$('#case').querySelector('option[value="'+job.id+'"]')){
      $('#case').add(new Option(job.id+' · '+job.name,job.id));
    }
  }
}
start();

$('#handoff').onclick=()=>{
 if(!current?.source)return
 const notes=Object.fromEntries(Object.entries(current.review).map(([k,d])=>[k,decisions[d.status]||'未判定']))
 try{sessionStorage.setItem('rfq-public-v3',JSON.stringify({id:current.id,notes}))}catch{return notice('无法传递判定，请允许本页使用会话存储。')}
 location.href='../quote-engine/?rfq='+current.id+'#draft'
}
