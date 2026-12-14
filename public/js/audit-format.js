import {esc,fmtDate,fmtRelative,badgeHtml,openDrawer} from './components.js';
import {launchStewardInvestigation,STEWARD_SPARKLE_SVG} from './steward-handoff.js';
const modules={logs:'日志',pve:'虚拟机',openlucky:'反代',auth:'认证',mesh:'组网',sub:'订阅',vps:'节点',settings:'设置',system:'系统',scheduler:'定时任务',iconhub:'图标库',portal:'首页门户',personal:'个人空间',proactive_assistant:'主动中枢',agent_chat:'协同聊天',model_gateway:'模型网关',vault:'密钥库',mcp:'MCP 工具',plugins:'插件中心',backup:'备份恢复',cli_updater:'CLI 升级'};
const actions={pve_vnc_open:'打开 VNC 控制台',pve_term_open:'打开终端',pve_iso_rename:'重命名 ISO',pve_apt_refresh:'检查系统更新',toggle_waf:'调整 WAF 防护',delete_web_rule:'删除反代规则',create_web_rule:'新增反代规则',update_web_rule:'更新反代规则',oidc_login:'单点登录',login:'登录',logout:'退出登录',export_backup:'创建配置快照',update_settings:'更新系统设置',pin_security_event:'标星日志',unpin_security_event:'取消日志标星',clear_security_events:'清理异常列表',prune_expired_logs:'清理过期日志',order_service_groups:'调整分组排序',assign_service_group:'调整服务分组',rename_service_group:'重命名服务分组',iconhub_create:'上传图标',iconhub_update:'编辑图标',iconhub_delete:'删除图标',iconhub_reset:'恢复默认图标',setup_pin:'设置二级密码',change_pin:'修改二级密码',change_pin_failed:'修改二级密码失败',unlock_ledger:'解锁往来账',unlock_failed:'解锁往来账失败',unlock_rate_limited:'二级密码触发限流',session_tool_create:'新建派生会话',retry_message:'重试消息',update_room:'更新频道',create_room:'新建频道',delete_room:'删除频道',send_message:'发送消息',resolve_event:'处理事件',dismiss_event:'忽略提醒',triage_event:'处理提醒',create_provider:'添加模型源',update_provider:'更新模型源',delete_provider:'删除模型源',update_slots:'更新路由槽位',rotate_compat_api_key:'轮换网关密钥',codex_oauth_exchange:'Codex OAuth 授权',toggle_model:'切换模型状态'};
export function auditPresentation(row){
 let target=String(row.target||'—');const parts=target.split('/');
 if(row.module==='pve'&&parts.length>=4&&['qemu','lxc'].includes(parts[2]))target=`${parts[2]==='qemu'?'虚拟机':'容器'} #${parts[3]} · ${parts[1]}`;
 target=target.replace(/\s*\([0-9a-f]{8}-[0-9a-f-]{27,}\)$/i,'');
 const detail=String(row.detail||'');
 if(row.action==='delete_web_rule'){const domain=detail.match(/delete all home rules:\s*(\S+)/i)?.[1];if(domain)target=domain;}
 let action=actions[row.action]||'管理操作';
 if(row.action==='toggle_waf')action=/^Enabled WAF/i.test(detail)?'启用 WAF 防护':/^Disabled WAF/i.test(detail)?'关闭 WAF 防护':action;
 const descriptions={pve_vnc_open:'签发一次性控制台会话',pve_term_open:'签发一次性终端会话',pve_iso_rename:'更新镜像文件名',delete_web_rule:'移除反代规则',oidc_login:'通过统一身份认证登录',login:'用户登录',logout:'用户退出登录',toggle_waf:'更新服务的安全防护路径'};
 return {module:modules[row.module]||row.module||'系统',action,target,summary:descriptions[row.action]||detail||'操作已记录'};
}
export function auditTimelineRow(row,index){const p=auditPresentation(row);const stamp=fmtDate(row.createdAt);return `<div class="audit-row overview-audit-row"><div class="audit-time" title="${esc(stamp)}"><span class="mono">${esc(stamp.slice(5))}</span><span class="muted">${esc(fmtRelative(row.createdAt))}</span></div><div class="audit-main"><div class="audit-main-title">${badgeHtml(p.module,'neutral')}<strong>${esc(p.action)}</strong></div><div class="audit-main-detail" title="${esc(p.target+' · '+p.summary)}"><span>${esc(p.target)}</span><span class="muted"> · ${esc(p.summary)}</span></div></div><span class="audit-actor mono muted" title="${esc(row.actor||'system')}">${esc(row.actor||'system')}</span>${badgeHtml(row.status==='error'?'失败':'成功',row.status==='error'?'danger':'ok')}<button type="button" class="btn btn-ghost btn-sm audit-detail-button" data-audit-detail="${index}" aria-label="查看审计详情 ${index+1}">详情</button></div>`;}
async function handoffFailedAuditRow(row,btn,closeFn){
 if(!row||!btn||btn.disabled)return;
 const p=auditPresentation(row);
 const origHtml=btn.innerHTML;
 btn.disabled=true;
 btn.innerHTML=`${STEWARD_SPARKLE_SVG}<span>发起中…</span>`;
 try{
  const res=await launchStewardInvestigation({
   sourcePlugin:row.module||'audit',
   title:`审计失败 · ${p.action}`,
   summary:`${p.module}「${p.action}」操作失败（${p.target}）`,
   target:row.target||p.target||'—',
   errorText:row.detail||p.summary||'',
   logExcerpt:JSON.stringify(row,null,2),
   metadata:{
    模块:`${p.module} (${row.module||'audit'})`,
    动作:`${p.action} (${row.action||'—'})`,
    操作者:row.actor||'system',
    结果:'失败',
    发生时间:fmtDate(row.createdAt),
   },
  });
  if(res?.ok&&typeof closeFn==='function')closeFn();
 }finally{
  if(typeof document!=='undefined'&&document.body.contains(btn)){
   btn.disabled=false;
   btn.innerHTML=origHtml;
  }
 }
}
export function showAuditDetail(row){
 const p=auditPresentation(row);
 const isErr=row?.status==='error';
 openDrawer({
  title:p.action,
  subtitle:fmtDate(row.createdAt),
  contentHtml:`<dl class="audit-detail-list"><dt>模块</dt><dd>${esc(p.module)}</dd><dt>对象</dt><dd>${esc(p.target)}</dd><dt>操作者</dt><dd>${esc(row.actor||'system')}</dd><dt>结果</dt><dd>${isErr?'失败':'成功'}</dd><dt>动作标识</dt><dd>${esc(row.action)}</dd><dt>原始对象</dt><dd>${esc(row.target||'—')}</dd><dt>完整说明</dt><dd>${esc(row.detail||'—')}</dd></dl>${isErr?`<div class="logs-drawer-actions" style="margin-top:16px;display:flex;justify-content:flex-end;"><button type="button" class="btn btn-primary btn-sm" id="auditDetailAskStewardBtn">${STEWARD_SPARKLE_SVG}<span>交由管家排查</span></button></div>`:''}`,
  onMount(bodyEl,{close}){
   if(!isErr)return;
   bodyEl.querySelector('#auditDetailAskStewardBtn')?.addEventListener('click',(e)=>{
    handoffFailedAuditRow(row,e.currentTarget,close);
   });
  },
 });
}
export function auditTableHtml(rows){return `<div class="table-wrap"><table class="data-table audit-table"><colgroup><col style="width:112px"><col style="width:108px"><col style="width:136px"><col style="width:22%"><col style="width:90px"><col><col style="width:68px"></colgroup><thead><tr>${['时间','模块','动作','对象','操作者','说明','结果'].map(t=>`<th>${t}</th>`).join('')}</tr></thead><tbody>${rows.map((row,index)=>{const p=auditPresentation(row);const isErr=row.status==='error';return `<tr><td><span class="audit-cell-text mono" title="${esc(fmtDate(row.createdAt))}">${esc(fmtRelative(row.createdAt))}</span></td><td title="${esc(p.module)}">${badgeHtml(p.module,'neutral')}</td><td><span class="audit-cell-text" title="${esc(row.action)}">${esc(p.action)}</span></td><td><span class="audit-cell-text mono" title="${esc(row.target)}">${esc(p.target)}</span></td><td><span class="audit-cell-text mono" title="${esc(row.actor)}">${esc(row.actor||'system')}</span></td><td><div class="audit-summary-cell"><span class="audit-cell-text" title="${esc(row.detail)}">${esc(p.summary)}</span><div style="display:inline-flex;align-items:center;gap:6px;flex-shrink:0;">${isErr?`<button type="button" class="btn btn-primary btn-sm" data-audit-ask-steward="${index}">${STEWARD_SPARKLE_SVG}<span>交由管家排查</span></button>`:''}<button type="button" class="btn btn-ghost btn-sm" data-audit-detail="${index}" aria-label="查看审计详情 ${index+1}">详情</button></div></div></td><td>${badgeHtml(isErr?'失败':'成功',isErr?'danger':'ok')}</td></tr>`;}).join('')}</tbody></table></div>`;}
export function bindAuditDetails(host,rows){host.querySelectorAll('[data-audit-detail]').forEach(b=>b.addEventListener('click',()=>showAuditDetail(rows[Number(b.dataset.auditDetail)])));host.querySelectorAll('[data-audit-ask-steward]').forEach(b=>b.addEventListener('click',(e)=>{e.stopPropagation();handoffFailedAuditRow(rows[Number(b.dataset.auditAskSteward)],b);}));}
