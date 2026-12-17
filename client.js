/**
 * dsh-expert-hub 浏览器半（client half）。
 *
 * 模块形态遵循宿主 client bundle 约定：window.__ModuleLoader__.load({ id, factory })、
 * CJS 包装、只通过注入的 require 解析 react 外部依赖、零构建（本文件就是 package.json
 * exports 的 "./client" 产物）。id 必须精确等于包名，否则 loader 拒绝注册。
 *
 * 扩展位置：
 *   - conversation.input.dock 专家欢迎语和快捷指令
 *   - settings.section（id 'expert-hub'，order 44，label「专家中心」）
 *       ExpertCenterPage：已安装 / WorkBuddy 市场 / 新建与导入 三个 Tab，
 *       搜索 + 分类筛选 + 排序，详情抽屉（role.md 全文 / 技能正文折叠 /
 *       快捷提示词），编辑表单、新建表单、URL / 本地路径导入、warnings、空态、
 *       骨架屏、内联成功/错误提示、二次确认删除。
 *   - conversation.input.left（id 'expert-hub'，order 40）
 *       ExpertCapsule：当前专家头像 + 名字（无则「专家」），自管 popover（搜索、
 *       当前 ✓、不用专家、列表项头像/名字/职业），POST /switch 切换；请求中禁用
 *       并显示 spinner，错误内联在 popover 内。
 *   - 不注册 conversation.input.overlay：弹层挂在胶囊内部，避免与其他插件抢层。
 *
 * 路由全部为文档相对路径（'expert-hub/state' 等，无前导斜杠，依赖 shell 的
 * <base href="./">）；fetch 带 credentials:'same-origin'；头像直接用接口返回的
 * avatarUrl（同为文档相对 URL）。
 *
 * 刷新：popover 每次打开都重新 GET /state?sessionId=；动作后刷新；apply 时建立
 * 一条 EventSource('expert-hub/events')（事件 state → 重新拉取，断线 5s 重连，
 * 卸载时关闭）供两个座位同时订阅；设置页在 visibilitychange 时刷新。
 *
 * 样式：<style data-plugin="dsh-expert-hub">，selector 前缀 .eh-，只用 --dsw-* token
 * （带硬回退，深浅色都可读），apply 返回的清理函数负责移除该 <style>。
 */
window.__ModuleLoader__.load({
  id: 'dsh-expert-hub',
  factory: function (require) {
    var module = { exports: {} }
    var exports = module.exports

    var NS = 'dsh-expert-hub'
    // 文档相对基址：origin 根路径与带前缀挂载都成立。
    var API_BASE = 'expert-hub'
    var MONO = 'var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)'
    var AVATAR_GLYPH = ''
    var UNCATEGORIZED = '·uncategorized·'
    var ID_RE = /^[a-z0-9][a-z0-9-]*$/
    var AVATAR_MAX_BYTES = 2 * 1024 * 1024
    var AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp']
    var TABS = [
      { id: 'installed', key: 'tab.installed' },
      { id: 'market', key: 'tab.market' },
      { id: 'create', key: 'tab.create' }
    ]

    var CSS = `
/* Expert launcher and its live editor */
.eh-welcome,.eh-welcome-edit {
  --ink:var(--dsw-alias-label-primary,inherit); --blue:color-mix(in srgb,#4983ff 72%,currentColor);
  --line:color-mix(in srgb,currentColor 12%,transparent); --wash:color-mix(in srgb,currentColor 4%,transparent);
  color:var(--ink); min-width:0; width:100%; box-sizing:border-box; container-type:inline-size;
  font:13px/1.55 'PingFang SC','Microsoft YaHei',sans-serif; text-align:left;
}
.eh-welcome {margin:4px 0 12px; padding:0 3px; max-height:max(212px,35vh); overflow:auto}
.eh-home-launch:not([data-home]):not(.eh-floating),.eh-welcome.eh-floating:not(:has(.eh-shortcuts)) {display:none}
.eh-welcome.eh-floating {
  width:min(var(--dsh-composer-card-max-width, 800px),calc(100% - 2 * var(--dsh-composer-side-clearance, 16px)));
  margin:0 auto 2px;padding:4px 0;overflow:visible;max-height:none;flex:none;
}
.eh-welcome.eh-floating .eh-shortcuts {
  display:flex;align-items:center;gap:2px;box-sizing:border-box;width:max-content;max-width:100%;
  margin:auto;padding:4px;border:1px solid var(--line);border-radius:18px;
  background:var(--dsw-alias-bg-base,Canvas);box-shadow:0 3px 14px #101d3710,0 1px 3px #101d3708;
  overflow-x:auto;scrollbar-width:none;overscroll-behavior-x:contain;scroll-snap-type:x proximity;
}
.eh-floating .eh-shortcuts::-webkit-scrollbar {display:none}
.eh-floating .eh-shortcuts button {
  height:32px;flex:none;max-width:165px;padding:0 12px;border-radius:14px;background:transparent;
  font-size:12.5px;font-weight:500;scroll-snap-align:center;
}
.eh-floating .eh-shortcuts svg {width:15px;height:15px}
.eh-floating .eh-shortcuts button[data-send] span:after {content:' ↗';color:var(--blue)}
@container (max-width:680px) {
  .eh-floating .eh-shortcuts button {padding:0 9px;gap:4px}
}
.eh-home-launch .eh-shortcuts button[aria-pressed=true] {color:var(--blue);background:color-mix(in srgb,#4983ff 14%,transparent);box-shadow:inset 0 0 0 1px var(--blue)}
.eh-home-stack {flex:none!important; padding-bottom:clamp(0px,4vh,32px)!important}
.eh-home-stack > :first-child:not(.eh-home-entry) {display:none!important}
.eh-home-stack > .eh-home-entry,.eh-home-stack .eh-home-launch {order:-1!important;flex:none!important;max-height:none!important;overflow:visible!important}
.eh-home-stack .eh-home-launch {width:min(820px,calc(100% - 32px));margin:8px auto clamp(8px,3vh,32px);padding:0;text-align:center}
.eh-home-stack .eh-home-launch summary {justify-content:center;gap:10px}
.eh-home-stack .eh-home-launch summary strong {font-size:clamp(18px,2vw,23px);letter-spacing:.01em}
.eh-home-stack .eh-home-launch summary small {display:none}
.eh-home-stack .eh-home-launch p {max-width:620px;margin:9px auto 20px;text-wrap:balance;font-size:14px;line-height:1.75}
.eh-home-stack .eh-home-launch .eh-shortcuts {max-width:760px;margin:auto;gap:9px}
.eh-home-stack .eh-home-launch .eh-wmark {width:36px;height:36px;border-radius:11px}
.eh-home-launch .eh-send-note {display:none}
.eh-home-stack .eh-send-note {display:block;margin-top:5px;color:var(--blue)}
@media (max-height:540px) {
  .eh-home-stack {padding-bottom:0!important;gap:4px!important}
  .eh-home-stack .eh-home-launch {margin:3px auto 5px}
  .eh-home-stack .eh-home-launch p {margin:3px auto 9px;font-size:13px;max-width:730px;line-height:1.5}
  .eh-home-stack .eh-home-launch .eh-shortcuts button {height:33px}
}
.eh-welcome summary {display:flex;align-items:center;gap:9px;cursor:pointer;user-select:none;list-style:none;padding:4px 0}
.eh-welcome summary::-webkit-details-marker {display:none}
.eh-welcome summary strong {font-size:15px;letter-spacing:.02em;font-weight:600;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.eh-welcome summary small {margin-left:auto;white-space:nowrap;opacity:.65;font-size:11.5px}
.eh-welcome summary>svg {opacity:.65;transition:transform .18s}
.eh-welcome details[open] summary>svg {transform:rotate(180deg)}
.eh-welcome svg,.eh-welcome-edit svg {display:block;flex:none}
.eh-wmark {display:grid;place-items:center;width:30px;height:30px;border-radius:10px;overflow:hidden;flex:none;background:#365fd7;color:white}
.eh-wmark img {width:100%;height:100%;object-fit:cover}
.eh-welcome p {margin:1px 0 12px 39px;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.7;opacity:.77}
.eh-shortcuts {display:grid;grid-template-columns:repeat(var(--eh-count),minmax(0,1fr));gap:7px}
.eh-welcome button,.eh-welcome-edit button {display:inline-flex;justify-content:center;align-items:center;gap:6px;min-width:0;cursor:pointer;font:inherit;color:inherit;border:0;background:none;padding:0;border-radius:7px;transition:background .15s,color .15s,box-shadow .15s}
.eh-shortcuts button {height:38px;background:color-mix(in srgb,currentColor 6%,transparent);padding:0 8px;border-radius:10px;font-weight:500}
.eh-shortcuts button span {overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.eh-shortcuts svg,.eh-welcome-edit .eh-add {color:var(--blue)}
.eh-shortcuts button:not(:disabled):hover,.eh-welcome-edit button:not(:disabled):hover {background:color-mix(in srgb,#4983ff 12%,transparent);color:var(--blue)}
.eh-shortcuts button:active {transform:translateY(1px)}
.eh-welcome-edit {grid-column:1/-1;display:grid;gap:14px}
.eh-welcome-edit * {box-sizing:border-box}
.eh-welcome-edit .eh-welcome {margin:0;padding:12px;border:1px solid var(--line);border-radius:14px;max-height:none}
.eh-welcome-edit .eh-welcome button:disabled {opacity:1}
.eh-welcome-edit button:disabled,.eh-welcome button:disabled {opacity:.35;cursor:default}
.eh-welcome-edit .eh-wbar,.eh-woptions,.eh-wtools {display:flex;align-items:center;gap:8px}
.eh-wbar {justify-content:space-between;font-weight:550}
.eh-wbar small {opacity:.62;font-size:12px;font-weight:400;font-variant-numeric:tabular-nums}
.eh-welcome-edit .eh-wbar button {font-size:12px;padding:4px 9px;background:var(--wash)}
.eh-welcome-edit textarea,.eh-welcome-edit input[type=text] {color:inherit;font:inherit;min-width:0;width:100%;background:transparent;border:1px solid var(--line);border-radius:9px;padding:8px 10px;outline:none}
.eh-welcome-edit textarea {resize:vertical;display:block;margin-top:-6px;min-height:76px;line-height:1.65}
.eh-welcome-edit :is(textarea,input[type=text]):focus {border-color:var(--blue);box-shadow:0 0 0 3px #4983ff1c}
.eh-woptions {gap:12px 24px;flex-wrap:wrap;padding:12px 0;border-block:1px solid var(--line)}
.eh-woptions label {display:flex;gap:8px;align-items:center;cursor:pointer;font-size:12px}
.eh-woptions input {appearance:none;cursor:pointer;margin:0;width:30px;height:18px;border-radius:12px;background:color-mix(in srgb,currentColor 24%,transparent);padding:3px;color:inherit}
.eh-woptions input:checked {background:#3868df}
.eh-woptions input:before {content:'';display:block;width:12px;height:12px;background:white;box-shadow:0 1px 3px #0002;border-radius:50%;transition:transform .18s}
.eh-woptions input:checked:before {transform:translateX(12px)}
.eh-wlist {display:grid;gap:7px;min-width:0}
.eh-pref {display:grid;grid-template-columns:20px minmax(92px,23%) minmax(0,1fr) 86px;align-items:center;gap:8px;min-width:0}
.eh-pref>small,.eh-whead {font-size:12px;opacity:.58;font-variant-numeric:tabular-nums}
.eh-wtools {gap:1px}
.eh-wtools button {height:30px;width:28px;opacity:.75}
.eh-wtools button:last-child:hover {background:#e6535314;color:#dc5151}
.eh-welcome-edit .eh-add {border:1px dashed var(--line);padding:8px;width:100%}
.eh-welcome :focus-visible,.eh-welcome-edit :is(button,input[type=checkbox]):focus-visible {outline:2px solid var(--blue);outline-offset:-2px}
@container (max-width:660px) { .eh-shortcuts {grid-template-columns:repeat(min(3,var(--eh-count)),minmax(0,1fr))} }
@container (max-width:480px) {
  .eh-welcome p {margin:5px 0 10px} .eh-shortcuts button {padding:0 4px;gap:4px;font-size:12px}
  .eh-pref {grid-template-columns:18px minmax(0,1fr) 86px;gap:5px;padding:8px 0;border-bottom:1px solid var(--line)}
  .eh-pref input:nth-child(3) {grid-area:2/1/3/-1} .eh-whead {display:none}
}
@container (max-width:300px) { .eh-shortcuts {grid-template-columns:repeat(min(2,var(--eh-count)),minmax(0,1fr))} .eh-welcome summary small {display:none} }
.eh-page { box-sizing: border-box; width: 100%; max-width: 1200px; margin: 0 auto; padding: 4px 2px 28px;
  display: flex; flex-direction: column; gap: 14px; color: var(--dsw-alias-label-primary, inherit); }
.eh-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden;
  clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }

/* ── 页头 ─────────────────────────────────────────────────────────────── */
.eh-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px 20px; flex-wrap: wrap; }
.eh-head-main { min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.eh-title { margin: 0; font-size: 18px; line-height: 24px; font-weight: 600; }
.eh-subtitle { margin: 0; max-width: 680px; font-size: 12px; line-height: 1.65;
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-counts { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.eh-count { display: inline-flex; align-items: center; height: 22px; padding: 0 9px; border-radius: 999px;
  font-size: 11px; line-height: 1; white-space: nowrap; color: var(--dsw-alias-label-secondary, inherit);
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.12));
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.2)); }
.eh-count[data-kind="update"] { color: var(--dsw-alias-brand-primary, #4f6ef7);
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 38%, transparent); }
.eh-head-side { display: flex; align-items: center; gap: 8px; }

/* ── Tabs ─────────────────────────────────────────────────────────────── */
.eh-tabs { display: flex; align-items: center; gap: 3px; width: max-content; max-width: 100%;
  padding: 3px; border-radius: 12px; overflow-x: auto;
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.12)); }
.eh-tab { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 13px;
  border: 0; border-radius: 9px; background: transparent; cursor: pointer; white-space: nowrap;
  font-size: 13px; line-height: 20px; font-weight: 500;
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-tab:hover { color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }
.eh-tab[data-active="true"] { color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-bg-layer-1, #fff); box-shadow: var(--dsw-shadow-lv1, 0 1px 2px rgba(0,0,0,.1)); }
.eh-tab-count { font-size: 11px; line-height: 16px; font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary, inherit); }

/* ── 面板与工具条 ─────────────────────────────────────────────────────── */
.eh-panels { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.eh-panel { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.eh-panel[hidden] { display: none; }
.eh-panel-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px 16px; flex-wrap: wrap; }
.eh-panel-head-side { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.eh-section-title { margin: 0; font-size: 14px; line-height: 20px; font-weight: 600; }
.eh-section-sub { margin: 3px 0 0; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary, inherit); }
.eh-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.eh-scope-filter { display: inline-flex; align-items: center; gap: 3px; margin: 0 0 10px;
  padding: 3px; border-radius: 10px; align-self: flex-start;
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.08));
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.16)); }
.eh-scope-btn { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 11px;
  border: 0; border-radius: 8px; background: transparent; cursor: pointer;
  font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary, inherit); }
.eh-scope-btn:hover { color: var(--dsw-alias-label-primary, inherit); }
.eh-scope-btn[data-active="true"] { color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,.18));
  box-shadow: 0 1px 2px rgba(0,0,0,.08); }
.eh-scope-count { font-size: 10.5px; opacity: .7; }
.eh-workspace-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 0 0 10px; min-width: 0; }
.eh-workspace-label { font-size: 12px; color: var(--dsw-alias-label-secondary, inherit); flex: none; }
.eh-workspace-select { min-width: 220px; max-width: 360px; }
.eh-workspace-path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: 11px; color: var(--dsw-alias-label-tertiary, inherit); }
.eh-migrate-panel { margin-top: 12px; padding: 12px; border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.25));
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,.06));
  display: flex; flex-direction: column; gap: 8px; }
.eh-migrate-panel .eh-field { display: flex; flex-direction: column; gap: 4px; }
.eh-migrate-actions { display: flex; justify-content: flex-end; gap: 8px; }
.eh-search-wrap { position: relative; flex: 1 1 230px; min-width: 170px; }
.eh-search-icon { position: absolute; left: 9px; top: 50%; transform: translateY(-50%);
  font-size: 13px; line-height: 1; pointer-events: none; color: var(--dsw-alias-label-tertiary, inherit); }
.eh-search { box-sizing: border-box; width: 100%; height: 32px; padding: 0 12px 0 29px;
  font-size: 13px; line-height: 20px; outline: none; border-radius: 9px;
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-bg-layer-1, transparent);
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.3)); }
.eh-search:focus { border-color: var(--dsw-alias-brand-primary, currentColor); }
.eh-search::placeholder { color: var(--dsw-alias-label-tertiary, inherit); }
.eh-select-wrap { display: inline-flex; }
.eh-select { height: 32px; max-width: 190px; padding: 0 8px; font-size: 12px; outline: none;
  border-radius: 9px; cursor: pointer;
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-bg-layer-1, transparent);
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.3)); }
.eh-select:focus { border-color: var(--dsw-alias-brand-primary, currentColor); }
.eh-matchline { margin: 0; font-size: 11px; line-height: 1.5; color: var(--dsw-alias-label-tertiary, inherit); }

/* ── 来源目录条 + 批量操作 ────────────────────────────────────────────── */
.eh-source { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; padding: 8px 11px;
  border-radius: 10px; font-size: 11px;
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.08));
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.22)); }
.eh-source-label { flex: none; color: var(--dsw-alias-label-tertiary, inherit); }
.eh-source-state { flex: none; font-size: 10px; line-height: 1;
  color: var(--dsw-alias-state-success-primary, #2e9e5b); }
.eh-source-state[data-ok="false"] { color: var(--dsw-alias-state-warn-primary, #c77700); }
.eh-source-path { flex: 1 1 200px; min-width: 0; font-family: ${MONO}; font-size: 11px; line-height: 1.5;
  color: var(--dsw-alias-label-secondary, inherit); overflow-wrap: anywhere; }
.eh-bulk { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.eh-bulk-hint { font-size: 11px; color: var(--dsw-alias-label-tertiary, inherit); }

/* ── 卡片网格 ─────────────────────────────────────────────────────────── */
.eh-grid { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); }
.eh-card { box-sizing: border-box; display: flex; flex-direction: column; gap: 7px; min-width: 0;
  padding: 12px; border-radius: 13px;
  background: var(--dsw-alias-bg-layer-1, transparent);
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.26));
  transition: border-color .15s ease, box-shadow .15s ease; }
.eh-card:hover { border-color: var(--dsw-alias-border-l2, rgba(127,127,127,.42));
  box-shadow: var(--dsw-shadow-lv1, 0 2px 8px rgba(0,0,0,.08)); }
.eh-card[data-broken="true"] { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #c77700) 45%, transparent); }
.eh-card[data-updatable="true"] { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 32%, var(--dsw-alias-border-l1, transparent)); }
.eh-card-head { display: flex; align-items: center; gap: 10px; min-width: 0; }
.eh-avatar { width: 46px; height: 46px; flex: none; border-radius: 12px; object-fit: cover;
  display: inline-flex; align-items: center; justify-content: center; font-size: 19px; line-height: 1;
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.16));
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-card-titles { min-width: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 2px; }
.eh-card-name-row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; min-width: 0; }
.eh-card-name { font-size: 14px; line-height: 20px; font-weight: 600; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.eh-card-sub { font-size: 11px; line-height: 16px; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; color: var(--dsw-alias-label-tertiary, inherit); }
.eh-icon { display: inline-block; flex: none; vertical-align: -2px; }
.eh-card-desc { margin: 0; min-height: 32px; font-size: 12px; line-height: 1.55;
  color: var(--dsw-alias-label-secondary, inherit); display: -webkit-box; -webkit-line-clamp: 2;
  -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.eh-card-skills { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; min-height: 21px; }
.eh-skill-pip { width: 21px; height: 21px; flex: none; border-radius: 7px;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 10px; line-height: 1; font-weight: 600; cursor: default;
  color: var(--dsw-alias-brand-primary, #4f6ef7);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 9%, transparent);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 22%, transparent); }
.eh-skill-pip:hover {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 16%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 36%, transparent); }
.eh-card-skills-empty { font-size: 10px; line-height: 21px;
  color: var(--dsw-alias-label-tertiary, inherit); }
.eh-tags { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.eh-tag { max-width: 100%; padding: 1px 8px; border-radius: 999px; font-size: 10px; line-height: 1.7;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  color: var(--dsw-alias-label-secondary, inherit);
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.13)); }
.eh-card-meta { display: flex; align-items: center; gap: 5px 10px; flex-wrap: wrap; font-size: 10px;
  line-height: 1.5; color: var(--dsw-alias-label-tertiary, inherit); }
.eh-meta { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.eh-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 2px; }
.eh-badge { display: inline-flex; align-items: center; gap: 2px; padding: 0 7px; border-radius: 999px;
  font-size: 10px; line-height: 17px; white-space: nowrap;
  color: var(--dsw-alias-label-tertiary, inherit);
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.3)); }
.eh-badge[data-kind="update"] { color: var(--dsw-alias-brand-primary, #4f6ef7);
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 40%, transparent); }
.eh-badge[data-kind="warn"] { color: var(--dsw-alias-state-warn-primary, #c77700);
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #c77700) 42%, transparent); }
.eh-badge[data-kind="ok"] { color: var(--dsw-alias-state-success-primary, #2e9e5b);
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #2e9e5b) 36%, transparent); }

/* ── 按钮 ─────────────────────────────────────────────────────────────── */
.eh-btn { display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  height: 30px; padding: 0 12px; border-radius: 8px; cursor: pointer;
  font-size: 12px; line-height: 18px; font-weight: 500; white-space: nowrap;
  color: var(--dsw-alias-label-primary, inherit); background: transparent;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.32)); }
.eh-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }
.eh-btn:disabled { opacity: .5; cursor: default; }
.eh-btn[data-variant="primary"] { color: var(--dsw-alias-label-primary-foreground, #fff);
  background: var(--dsw-alias-brand-primary, #4f6ef7); border-color: transparent; }
.eh-btn[data-variant="primary"]:hover:not(:disabled) { background: var(--dsw-alias-brand-primary, #4f6ef7); filter: brightness(1.06); }
.eh-btn[data-variant="danger"] { color: var(--dsw-alias-state-error-primary, #d5484f);
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d5484f) 45%, transparent); }
.eh-btn[data-variant="danger"]:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d5484f) 10%, transparent); }
.eh-btn-sm { height: 26px; padding: 0 9px; font-size: 11px; }
.eh-icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px;
  padding: 0; border: 0; border-radius: 8px; cursor: pointer; font-size: 13px; line-height: 1;
  color: var(--dsw-alias-label-secondary, inherit); background: transparent; }
.eh-icon-btn:hover:not(:disabled) { color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }
.eh-btn:focus-visible, .eh-icon-btn:focus-visible, .eh-tab:focus-visible, .eh-search:focus-visible,
.eh-select:focus-visible, .eh-cap:focus-visible, .eh-pop-item:focus-visible, .eh-pop-none:focus-visible,
.eh-skill-head:focus-visible, .eh-warns-toggle:focus-visible, .eh-textarea:focus-visible,
.eh-input:focus-visible, .eh-file:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, currentColor); outline-offset: 2px; }
.eh-spin { display: inline-block; width: 11px; height: 11px; flex: none; border-radius: 50%;
  border: 1.5px solid currentColor; border-top-color: transparent; animation: eh-spin .9s linear infinite; }
@keyframes eh-spin { to { transform: rotate(360deg); } }

/* ── 提示 / warnings / 空态 / 骨架 ───────────────────────────────────── */
.eh-notice { padding: 8px 12px; border-radius: 9px; font-size: 12px; line-height: 1.6;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.3)); }
.eh-notice[data-kind="ok"] { color: var(--dsw-alias-state-success-primary, #2e9e5b);
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #2e9e5b) 36%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #2e9e5b) 6%, transparent); }
.eh-notice[data-kind="error"] { color: var(--dsw-alias-state-error-primary, #d5484f);
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d5484f) 40%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d5484f) 6%, transparent); }
.eh-warns { border-radius: 10px; padding: 2px 11px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, #c77700) 38%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #c77700) 5%, transparent); }
.eh-warns-toggle { display: flex; align-items: center; gap: 6px; width: 100%; padding: 7px 0;
  border: 0; background: none; cursor: pointer; text-align: left; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-state-warn-primary, #c77700); }
.eh-warns-caret { flex: none; font-size: 10px; line-height: 1; }
.eh-warns-list { margin: 0 0 8px; padding-left: 18px; font-size: 11px; line-height: 1.6;
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-empty { display: flex; flex-direction: column; align-items: center; gap: 6px; text-align: center;
  padding: 36px 18px; border-radius: 14px;
  border: 1px dashed var(--dsw-alias-border-l1, rgba(127,127,127,.32));
  background: var(--dsw-alias-bg-layer-1, transparent); }
.eh-empty-face { font-size: 28px; line-height: 1; margin-bottom: 2px; }
.eh-empty-title { margin: 0; font-size: 13px; line-height: 20px; font-weight: 600;
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-empty-tip { margin: 0; max-width: 420px; font-size: 12px; line-height: 1.65;
  color: var(--dsw-alias-label-tertiary, inherit); }
.eh-empty .eh-btn { margin-top: 6px; }
.eh-skel-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(256px, 1fr)); }
.eh-skel-card { position: relative; height: 172px; overflow: hidden; border-radius: 14px;
  background: var(--dsw-alias-bg-layer-1, transparent);
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.2)); }
.eh-skel-card::after { content: ''; position: absolute; inset: 0;
  background: linear-gradient(90deg, transparent, var(--dsw-alias-bg-layer-2, rgba(127,127,127,.14)), transparent);
  animation: eh-shimmer 1.4s ease-in-out infinite; }
@keyframes eh-shimmer { from { transform: translateX(-100%); } to { transform: translateX(100%); } }

/* ── 新建 / 导入 / 表单 ───────────────────────────────────────────────── */
.eh-create-layout { display: grid; gap: 14px; align-items: start;
  grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr); }
.eh-create-side { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.eh-ai-import-wrap { width: 100%; max-width: 760px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
.eh-pack-bar { justify-content: flex-start; padding: 8px 10px; border-radius: 10px; color: var(--dsw-alias-label-primary, inherit);
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.26));
  background: var(--dsw-alias-bg-layer-1, transparent); }
.eh-pack-bar-label { font-size: 12px; font-weight: 600; opacity: .7; }
.eh-filebtn { position: relative; overflow: hidden; cursor: pointer; }
.eh-filebtn[data-busy="true"] { opacity: .55; cursor: default; pointer-events: none; }
.eh-filebtn-input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.eh-field-label { font-size: 12px; line-height: 18px; font-weight: 600;
  color: var(--dsw-alias-label-primary, inherit); }
.eh-ai-steps { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 6px;
  font-size: 12.5px; line-height: 19px; color: var(--dsw-alias-label-secondary, inherit); }
.eh-ai-steps li::marker { color: var(--dsw-alias-label-tertiary, inherit); }
.eh-panel-card { box-sizing: border-box; display: flex; flex-direction: column; gap: 10px;
  padding: 14px; border-radius: 14px;
  background: var(--dsw-alias-bg-layer-1, transparent);
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.26)); }
.eh-card-title { margin: 0; font-size: 14px; line-height: 20px; font-weight: 600; }
.eh-form { display: flex; flex-direction: column; gap: 11px; }
.eh-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.eh-label { font-size: 12px; line-height: 18px; font-weight: 600;
  color: var(--dsw-alias-label-primary, inherit); }
.eh-hint { margin: 0; font-size: 11px; line-height: 1.55; color: var(--dsw-alias-label-tertiary, inherit); }
.eh-input, .eh-textarea { box-sizing: border-box; width: 100%; padding: 7px 10px; font-size: 13px;
  line-height: 1.5; outline: none; border-radius: 9px; font-family: inherit;
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-bg-layer-1, transparent);
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.3)); }
.eh-input:focus, .eh-textarea:focus { border-color: var(--dsw-alias-brand-primary, currentColor); }
.eh-input::placeholder, .eh-textarea::placeholder { color: var(--dsw-alias-label-tertiary, inherit); }
.eh-textarea { resize: vertical; min-height: 62px; }
.eh-textarea.eh-role-input { min-height: 170px; font-family: ${MONO}; font-size: 12px; line-height: 1.65; }
.eh-form-row { display: grid; gap: 10px; grid-template-columns: 1fr 1fr; }
.eh-form-error { margin: 0; font-size: 11px; line-height: 1.5;
  color: var(--dsw-alias-state-error-primary, #d5484f); }
.eh-form-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 2px; }
.eh-avatar-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.eh-avatar-preview { width: 50px; height: 50px; flex: none; border-radius: 12px; object-fit: cover;
  display: inline-flex; align-items: center; justify-content: center; font-size: 21px; line-height: 1;
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.16));
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-avatar-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.eh-file { max-width: 100%; font-size: 11px; color: var(--dsw-alias-label-secondary, inherit); }
.eh-import-result { display: flex; flex-direction: column; gap: 5px; padding: 8px 10px; border-radius: 9px;
  font-size: 11px; line-height: 1.6; overflow-wrap: anywhere;
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.08));
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.22)); }
.eh-result-title { margin: 0; font-weight: 600; color: var(--dsw-alias-label-secondary, inherit); }
.eh-result-list { margin: 0; padding-left: 16px; color: var(--dsw-alias-label-tertiary, inherit); }
.eh-result-warns { display: flex; flex-direction: column; gap: 3px;
  color: var(--dsw-alias-state-warn-primary, #c77700); }
.eh-ai-example { margin: 0; padding: 8px 10px; border-radius: 9px; font-size: 12px; line-height: 1.6;
  overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary, inherit);
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.08));
  border: 1px dashed var(--dsw-alias-border-l2, rgba(127,127,127,.28)); }
.eh-skill-list { display: flex; flex-direction: column; gap: 10px; }
.eh-skill-row { display: flex; flex-direction: column; gap: 6px; padding: 8px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.22)); border-radius: 9px; }
.eh-skill-cards { display: flex; flex-direction: column; gap: 8px; }
.eh-skill-card { border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.22)); border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.07)); overflow: hidden; }
.eh-skill-card[data-open="true"] { border-color: var(--dsw-alias-border-l2, rgba(127,127,127,.36)); }
.eh-skill-card-head { display: flex; align-items: center; gap: 8px; padding: 8px 10px; }
.eh-skill-toggle { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 8px;
  background: none; border: 0; padding: 0; color: inherit; text-align: left; cursor: pointer; }
.eh-skill-chevron { flex: none; width: 12px; font-size: 11px; opacity: .75; }
.eh-skill-titles { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.eh-skill-title { font-size: 13px; line-height: 18px; font-weight: 600;
  color: var(--dsw-alias-label-primary, inherit); overflow-wrap: anywhere; }
.eh-skill-desc { font-size: 11px; line-height: 15px;
  color: var(--dsw-alias-label-secondary, inherit);
  overflow: hidden; display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; }
.eh-skill-count { flex: none; font-size: 11px; color: var(--dsw-alias-label-tertiary, inherit); }
.eh-skill-card-body { display: flex; flex-direction: column; gap: 8px; padding: 10px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.22)); }
.eh-skill-add { width: 100%; margin-top: 2px; padding: 9px 10px; border-radius: 10px;
  border: 1px dashed var(--dsw-alias-border-l2, rgba(127,127,127,.3));
  background: transparent; color: var(--dsw-alias-label-secondary, inherit);
  font-size: 12px; line-height: 16px; cursor: pointer; }
.eh-skill-add:hover { color: var(--dsw-alias-label-primary, inherit);
  border-color: var(--dsw-alias-border-l3, rgba(127,127,127,.45)); }
.eh-skill-import { display: flex; align-items: center; gap: 8px; }
.eh-skill-import .eh-input { flex: 1 1 auto; min-width: 0; }
.eh-skill-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
.eh-skill-manual { margin-top: 10px; }
.eh-skill-manual > summary { cursor: pointer; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-skill-manual .eh-skill-import { margin-top: 8px; }
.eh-ai-hint { margin: 8px 0 0; padding: 8px 10px; border-radius: 9px;
  border: 1px dashed var(--dsw-alias-border-l1, rgba(127,127,127,.32));
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-pop-foot-hint { margin-top: 4px; font-size: 11px; line-height: 16px;
  color: var(--dsw-alias-label-tertiary, inherit); }
.eh-picker-backdrop { position: fixed; inset: 0; z-index: 1100; display: flex;
  align-items: center; justify-content: center; padding: 16px; background: rgb(0 0 0 / 32%); }
.eh-picker { display: flex; flex-direction: column; gap: 10px; width: min(760px, 100%);
  max-height: min(82vh, 760px); padding: 16px; border-radius: 14px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.3));
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1, #fff));
  box-shadow: 0 20px 60px rgb(0 0 0 / 28%); }
.eh-picker-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.eh-picker-title { margin: 0; font-size: 15px; line-height: 22px; font-weight: 600; }
.eh-picker-tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.eh-picker-tools .eh-input { flex: 1 1 220px; min-width: 0; }
.eh-picker-tools .eh-select { flex: 0 1 170px; }
.eh-picker-list { flex: 1 1 auto; min-height: 120px; overflow-y: auto;
  display: flex; flex-direction: column; gap: 6px; padding: 2px; }
.eh-picker-item { display: flex; align-items: flex-start; gap: 9px; padding: 8px 10px;
  border-radius: 9px; border: 1px solid transparent; cursor: pointer; }
.eh-picker-item:hover { background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.08)); }
.eh-picker-item[data-added="true"] { opacity: .6; cursor: default; }
.eh-picker-item input { margin-top: 2px; flex: none; }
.eh-picker-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.eh-picker-name { display: flex; align-items: center; gap: 6px; font-size: 13px;
  line-height: 18px; font-weight: 600; overflow-wrap: anywhere; }
.eh-picker-added { font-size: 10px; font-weight: 400; padding: 0 6px; border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary, inherit); }
.eh-picker-desc { font-size: 12px; line-height: 17px; overflow-wrap: anywhere;
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-picker-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 2px; }
.eh-picker-path { font-family: ${MONO}; font-size: 10.5px; line-height: 15px;
  color: var(--dsw-alias-label-tertiary, inherit); overflow-wrap: anywhere; }
.eh-picker-empty { padding: 24px 12px; text-align: center; font-size: 12.5px; line-height: 1.7;
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-picker-foot { display: flex; align-items: center; justify-content: flex-end; gap: 8px;
  flex-wrap: wrap; padding-top: 4px; border-top: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.18)); }
.eh-picker-foot .eh-hint { margin-right: auto; }
.eh-trash-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.eh-trash-item { display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 8px 2px; border-top: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.22)); }
.eh-trash-item:first-child { border-top: 0; }
.eh-trash-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.eh-trash-name { font-size: 13px; font-weight: 500; color: var(--dsw-alias-label-primary, inherit); }
.eh-trash-actions { display: flex; align-items: center; gap: 6px; flex: none; }
@media (max-width: 640px) {
  .eh-trash-item { flex-wrap: wrap; }
  .eh-trash-actions { width: 100%; justify-content: flex-end; }
}

/* ── 遮罩 / 抽屉 / 对话框 ─────────────────────────────────────────────── */
.eh-overlay { position: fixed; inset: 0; z-index: 1000; display: flex;
  background: var(--dsw-alias-bg-mask-1, rgba(0,0,0,.38)); }
.eh-drawer { display: flex; flex-direction: column; margin-left: auto; width: min(620px, 100vw);
  height: 100vh; min-width: 0; outline: none;
  background: var(--dsw-alias-bg-base, #fff);
  border-left: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28));
  box-shadow: var(--dsw-shadow-lv3, -12px 0 40px rgba(0,0,0,.22));
  animation: eh-slide-in .18s ease-out; }
.eh-dialog { display: flex; flex-direction: column; margin: auto; width: min(980px, calc(100vw - 32px));
  max-height: calc(100vh - 56px); min-width: 0; outline: none; border-radius: 16px; overflow: hidden;
  background: var(--dsw-alias-bg-layer-2, #1c1c1e);
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28));
  box-shadow: var(--dsw-shadow-lv3, 0 18px 48px rgba(0,0,0,.24));
  animation: eh-pop-in .16s ease-out; }
@keyframes eh-slide-in { from { transform: translateX(24px); opacity: .4; } to { transform: none; opacity: 1; } }
@keyframes eh-pop-in { from { transform: translateY(8px); opacity: 0; } to { transform: none; opacity: 1; } }
.eh-dialog-head { display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 12px 16px; border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.2)); }
.eh-dialog-title { margin: 0; font-size: 14px; line-height: 20px; font-weight: 600;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.eh-dialog-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 16px;
  display: flex; flex-direction: column; gap: 12px; }
.eh-dialog-foot { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap;
  padding: 11px 16px; border-top: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.2)); }

/* ── 统一专家档案 ─────────────────────────────────────────────────────── */
.eh-studio-head { display: flex; align-items: flex-start; gap: 14px; padding: 2px 2px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.2)); }
.eh-studio-avatar { width: 64px; height: 64px; flex: none; border-radius: 16px; overflow: hidden;
  display: inline-flex; align-items: center; justify-content: center; font-size: 26px; line-height: 1;
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.16));
  color: var(--dsw-alias-label-secondary, inherit);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l1, rgba(127,127,127,.22)); }
.eh-studio-avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
.eh-studio-id { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
.eh-studio-name-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.eh-studio-name { margin: 0; font-size: 19px; line-height: 25px; font-weight: 600;
  color: var(--dsw-alias-label-primary, inherit); overflow-wrap: anywhere; }
.eh-studio-sub { margin: 0; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-studio-badges, .eh-studio-tags { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.eh-studio-avatar-btn { flex: none; cursor: pointer; align-self: center; }
.eh-studio-body { display: flex; flex-direction: column; gap: 14px; }
.eh-studio { display: flex; flex-direction: column; gap: 16px; }
.eh-studio-form-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; }
.eh-studio-form-grid .eh-span-2 { grid-column: 1 / -1; }
.eh-studio-hero { display: flex; align-items: flex-start; gap: 16px; padding: 4px 2px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.2)); }
.eh-studio-hero-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
.eh-studio-dirty { font-size: 11px; line-height: 16px; padding: 1px 8px; border-radius: 999px;
  color: var(--dsw-alias-state-warn-primary, #c77700);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, #c77700) 45%, transparent); }
.eh-studio-grid { display: grid; grid-template-columns: minmax(260px, 340px) minmax(0, 1fr); gap: 16px; align-items: start; }
.eh-studio-side, .eh-studio-main { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.eh-studio-card { display: flex; flex-direction: column; gap: 10px; padding: 12px 14px; border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.22));
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.06)); }
.eh-studio-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.eh-studio-h { margin: 0; font-size: 13px; line-height: 18px; font-weight: 600;
  color: var(--dsw-alias-label-primary, inherit); }
.eh-studio-count { font-size: 11px; color: var(--dsw-alias-label-tertiary, inherit); }
.eh-studio-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.eh-studio-label { font-size: 12px; line-height: 16px; color: var(--dsw-alias-label-secondary, inherit); }
.eh-studio-danger { margin-right: auto; }
.eh-studio .eh-textarea.eh-role-input, .eh-studio textarea[rows="12"] { min-height: 240px; }
@media (max-width: 900px) {
  .eh-studio-grid { grid-template-columns: minmax(0, 1fr); }
  .eh-dialog { width: calc(100vw - 20px); }
}
@media (max-width: 640px) {
  .eh-studio-form-grid { grid-template-columns: minmax(0, 1fr); }
  .eh-studio-form-grid .eh-span-2 { grid-column: auto; }
  .eh-skill-import { flex-direction: column; align-items: stretch; }
  .eh-picker-tools { flex-direction: column; align-items: stretch; }
  .eh-picker { padding: 12px; }
}

/* ── 详情 ─────────────────────────────────────────────────────────────── */
.eh-detail-top { display: flex; align-items: center; gap: 12px; min-width: 0; }
.eh-detail-face { width: 56px; height: 56px; flex: none; border-radius: 14px; object-fit: cover;
  display: inline-flex; align-items: center; justify-content: center; font-size: 24px; line-height: 1;
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.16));
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-detail-titles { min-width: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 2px; }
.eh-detail-name { font-size: 16px; line-height: 22px; font-weight: 600; overflow-wrap: anywhere; }
.eh-detail-prof { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary, inherit); }
.eh-detail-id { font-family: ${MONO}; font-size: 11px; line-height: 16px;
  color: var(--dsw-alias-label-tertiary, inherit); overflow-wrap: anywhere; }
.eh-detail-desc { margin: 0; font-size: 13px; line-height: 1.7; white-space: pre-wrap;
  overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary, inherit); }
.eh-detail-meta { display: flex; align-items: center; gap: 5px 8px; flex-wrap: wrap; }
.eh-section { overflow: hidden; border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.26)); }
.eh-section-head { display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 8px 12px; font-size: 12px; line-height: 18px; font-weight: 600;
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.08)); }
.eh-section-count { font-weight: 400; color: var(--dsw-alias-label-tertiary, inherit); }
.eh-role-text { margin: 0; padding: 12px; max-height: 340px; overflow: auto; font-family: ${MONO};
  font-size: 12px; line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere;
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-section-pad { padding: 10px 12px; }
.eh-skill { border-top: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.18)); }
.eh-skill-head { display: flex; align-items: center; justify-content: space-between; gap: 8px;
  width: 100%; padding: 8px 12px; border: 0; background: transparent; cursor: pointer;
  text-align: left; font-size: 12px; line-height: 18px; color: inherit; }
.eh-skill-head:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.1)); }
.eh-skill-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.eh-skill-meta { display: inline-flex; align-items: center; gap: 6px; flex: none;
  font-size: 11px; color: var(--dsw-alias-label-tertiary, inherit); }
.eh-skill-body { margin: 0; padding: 0 12px 12px; max-height: 280px; overflow: auto; font-family: ${MONO};
  font-size: 11px; line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere;
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-quick { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.eh-quick-item { padding: 3px 9px; border-radius: 8px; font-size: 11px; line-height: 1.6;
  color: var(--dsw-alias-label-secondary, inherit);
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.1)); }

/* ── 会话输入框左侧胶囊 + 自管 popover ────────────────────────────────── */
.eh-cap-wrap { position: relative; display: inline-flex; }
.eh-cap { display: inline-flex; align-items: center; gap: 5px; height: 28px; max-width: 210px;
  padding: 0 10px; border: none; border-radius: 24px; background: transparent; cursor: pointer;
  font-size: 13px; line-height: 20px; font-weight: 500;
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-cap:hover:not(:disabled) { color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }
.eh-cap:disabled { opacity: .6; cursor: default; }
.eh-cap[data-open="true"] { color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }
.eh-cap-avatar { width: 18px; height: 18px; flex: none; border-radius: 5px; object-fit: cover;
  display: inline-flex; align-items: center; justify-content: center; font-size: 11px; line-height: 1;
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.18)); }
.eh-cap-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.eh-cap-caret { display: inline-flex; flex: none; font-size: 10px; line-height: 1;
  color: var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary, inherit));
  transition: transform .12s ease; }
.eh-cap-caret[data-open="true"] { transform: rotate(180deg); }
.eh-pop { position: absolute; bottom: calc(100% + 4px); left: 0; z-index: 10000; box-sizing: border-box;
  display: flex; flex-direction: column; width: 430px; max-width: min(520px, calc(100vw - 24px));
  max-height: 430px; overflow-y: auto; padding: 5px; border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2, #1c1c1e);
  border: 1px solid var(--dsw-alias-border-inverted, rgba(127,127,127,.35));
  box-shadow: var(--dsw-shadow-lv3, 0 8px 24px rgba(0,0,0,.18));
  animation: eh-pop-in .14s ease-out; }
.eh-pop-head { position: sticky; top: 0; z-index: 1; padding: 2px 2px 6px;
  background: inherit; }
.eh-pop-search { box-sizing: border-box; width: 100%; height: 30px; padding: 0 10px; font-size: 12px;
  outline: none; border-radius: 8px; color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-bg-layer-2, transparent);
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28)); }
.eh-pop-search:focus { border-color: var(--dsw-alias-brand-primary, currentColor); }
.eh-pop-search::placeholder { color: var(--dsw-alias-label-tertiary, inherit); }
.eh-pop-list { display: flex; flex-direction: column; gap: 1px; }
.eh-pop-groups { display: flex; flex-direction: column; gap: 8px; }
.eh-pop-group { display: flex; flex-direction: column; gap: 4px; }
.eh-pop-group-title { display: flex; align-items: center; gap: 6px; padding: 2px 4px;
  font-size: 10.5px; line-height: 15px; font-weight: 600; letter-spacing: .04em;
  color: var(--dsw-alias-label-tertiary, inherit); }
.eh-pop-group-count { font-weight: 500; opacity: .8; }
.eh-pop-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 5px; }
.eh-pop-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 7px;
  border: 1px solid transparent; border-radius: 9px; background: transparent; cursor: pointer; text-align: left;
  color: var(--dsw-alias-label-primary, inherit); box-sizing: border-box; min-width: 0; }
.eh-pop-item[data-library="project"] { border-color: var(--dsw-alias-border-l1, rgba(127,127,127,.22)); }
.eh-pop-item:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12));
  border-color: var(--dsw-alias-border-l1, rgba(127,127,127,.3)); }
.eh-pop-item[data-current="true"] {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 8%, transparent); }
.eh-pop-item:disabled { opacity: .55; cursor: default; }
.eh-pop-avatar { width: 26px; height: 26px; flex: none; border-radius: 7px; object-fit: cover;
  display: inline-flex; align-items: center; justify-content: center; font-size: 14px; line-height: 1;
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.18)); }
.eh-pop-main { min-width: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 1px; }
.eh-pop-name { font-size: 13px; line-height: 18px; font-weight: 500; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.eh-pop-prof { font-size: 11px; line-height: 16px; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; color: var(--dsw-alias-label-tertiary, inherit); }
.eh-pop-check { flex: none; font-size: 12px; line-height: 1;
  color: var(--dsw-alias-state-success-primary, #2e9e5b); }
.eh-pop-error { padding: 6px 8px; margin: 2px 0; border-radius: 8px; font-size: 11px; line-height: 1.55;
  color: var(--dsw-alias-state-error-primary, #d5484f);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary, #d5484f) 38%, transparent); }
.eh-pop-empty { padding: 8px; font-size: 12px; line-height: 1.6;
  color: var(--dsw-alias-label-secondary, inherit); }
.eh-pop-empty-tip { display: block; margin-top: 2px; font-size: 11px;
  color: var(--dsw-alias-label-tertiary, inherit); }
.eh-pop-sep { height: 1px; margin: 4px 6px; background: var(--dsw-alias-border-l1, rgba(127,127,127,.2)); }
.eh-pop-none { display: flex; align-items: center; gap: 5px; width: 100%; padding: 7px 8px;
  border: 0; border-radius: 9px; background: transparent; cursor: pointer; text-align: left;
  font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary, inherit); }
.eh-pop-none:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d5484f) 8%, transparent);
  color: var(--dsw-alias-state-error-primary, #d5484f); }
.eh-pop-none:disabled { opacity: .55; cursor: default; }
.eh-pop-foot { margin-top: 4px; padding: 6px 8px 4px; font-size: 11px; line-height: 1.5;
  color: var(--dsw-alias-label-tertiary, inherit);
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.2)); }

@media (max-width: 860px) {
  .eh-create-layout { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 560px) {
  .eh-form-row { grid-template-columns: minmax(0, 1fr); }
  .eh-grid, .eh-skel-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (prefers-reduced-motion: reduce) {
  .eh-spin, .eh-skel-card::after { animation: none; }
  .eh-drawer, .eh-dialog, .eh-pop { animation: none; }
}
`

    /**
     * 注入本插件的 scoped 样式表（幂等）。返回这次调用创建的 <style>，
     * 由 apply 的清理函数负责移除；已存在时返回 null。
     */
    function ensureStyle () {
      if (typeof document === 'undefined' || document === null) return null
      if (document.head === undefined || document.head === null) return null
      if (typeof document.querySelector === 'function' &&
        document.querySelector('style[data-plugin="' + NS + '"]') !== null) return null
      var tag = document.createElement('style')
      tag.setAttribute('data-plugin', NS)
      tag.textContent = CSS
      document.head.appendChild(tag)
      return tag
    }

    /** 移除 ensureStyle() 创建的 <style>；null-safe。 */
    function removeStyle (tag) {
      if (tag === null || tag === undefined) return
      if (typeof tag.remove === 'function') {
        tag.remove()
        return
      }
      if (tag.parentNode !== null && tag.parentNode !== undefined) tag.parentNode.removeChild(tag)
    }

    var React = require('react')
    var el = React.createElement

    // ── locale 字典（注册进 client locale 服务；同时作为内置回退）───────────
    var DICTS = {
      zh: {
        'page.label': '专家中心',
        'page.title': '专家中心',
        'page.subtitle': '统一管理本机专家：导入 WorkBuddy 专家、自己创建，按会话切换角色与技能。',
        'page.aiEditHint': '也可以直接在对话里让 AI 改专家，例如：“把「像素君」的职业改成 UI 工程师”“给「像素君」加一个技能：设计评审清单”。',
        'page.countInstalled': '已安装 {n}',
        'page.countAvailable': '市场 {n}',
        'page.countUpdatable': '可更新 {n}',
        'page.refresh': '刷新',
        'page.refreshing': '刷新中…',
        'page.retry': '重试',
        'page.close': '关闭',
        'page.cancel': '取消',
        'page.delete': '删除',
        'page.edit': '编辑',
        'page.detail': '详情',
        'page.update': '更新',
        'page.import': '导入',
        'page.export': '导出',
        'page.busy': '处理中…',
        'page.loading': '加载中…',
        'page.loadFailed': '加载失败',

        'tab.installed': '已安装',
        'tab.market': 'WorkBuddy 市场',
        'tab.create': 'AI 添加',

        'search.placeholder': '搜索名称、职业或标签…',
        'search.label': '搜索专家',
        'category.label': '分类筛选',
        'category.all': '全部分类',
        'category.none': '未分类',
        'sort.label': '排序方式',
        'sort.order': '默认顺序',
        'sort.name': '按名称',
        'matches': '匹配 {n} 位专家',

        'installed.emptyTitle': '还没有安装专家',
        'installed.emptyTip': '去 WorkBuddy 市场导入现成专家，或新建一个属于你的专家。',
        'installed.emptyAction': '去市场看看',
        'installed.noMatchTitle': '没有匹配的专家',
        'installed.noMatchTip': '换个关键词，或清除当前的搜索与分类筛选。',
        'installed.clearFilters': '清除筛选',
        'installed.skills': '{n} 个技能',
        'installed.noSkills': '无技能',
        'installed.roleChars': '{n} 字角色',
        'installed.updatable': '可更新',
        'installed.broken': '解析失败',
        'installed.confirmDelete': '确认删除',
        'library.global': '全局',
        'library.project': '项目',
        'library.all': '全部',
        'library.filterLabel': '专家范围',
        'library.workspace': '工作区',
        'library.selectWorkspace': '选择工作区…',
        'library.noWorkspaces': '还没有已登记的工作区，请先在侧栏添加工作区。',
        'workspace.unavailable': '目录不可用',
        'installed.deleteHint': '删除后移入回收站，可在页面底部恢复。',
        'installed.deleteDone': '已删除「{name}」',
        'installed.updateOneDone': '已更新「{name}」',
        'installed.importOneDone': '已导入「{name}」',
        'installed.actionFailed': '操作失败：{message}',

        'market.title': 'WorkBuddy 市场',
        'market.subtitle': '扫描 WorkBuddy 专家目录；更新会用源专家覆盖本机副本。',
        'market.sourceLabel': '来源目录',
        'market.sourceMissing': '来源目录不存在',
        'market.sourceMissingHint': '该路径下没有找到专家目录。请确认 WorkBuddy 已安装，或检查 expert-hub 的 sourcePath 配置。',
        'market.importAll': '全部导入（{n}）',
        'market.updateAll': '全部更新（{n}）',
        'market.emptyTitle': '市场里还没有专家',
        'market.emptyTip': '没有扫描到 WorkBuddy 专家。安装专家后点「刷新」重新扫描。',
        'market.noMatchTitle': '没有匹配的专家',
        'market.noMatchTip': '换个关键词或分类试试。',
        'market.refreshed': '已重新扫描来源目录',
        'market.warningsToggle': '扫描提示（{n}）',
        'market.partialFailed': '成功 {done} 个，失败 {failed} 个',
        'market.importDone': '已导入 {n} 个专家',
        'market.updateDone': '已更新 {n} 个专家',
        'market.importFailed': '导入失败：{message}',

        'create.title': '新建专家',
        'create.subtitle': '填写角色提示词与元信息，保存后即可在会话胶囊里切换使用。',
        'create.aiEditHint': '创建后也可以直接在对话里让 AI 继续修改：改角色提示词、加技能、换职业或补充边界。',
        'create.displayName': '显示名 *',
        'create.displayNamePlaceholder': '例如：像素君',
        'create.id': '专家 ID',
        'create.idHint': '仅小写字母、数字与连字符，留空自动生成。',
        'create.profession': '职业 / 称号',
        'create.professionPlaceholder': '例如：UI 设计师',
        'create.description': '一句话简介 *',
        'create.descriptionPlaceholder': '这个专家擅长什么？',
        'create.tags': '标签',
        'create.tagsPlaceholder': 'UI设计, 组件库',
        'create.tagsHint': '用逗号分隔，最多 8 个。',
        'create.quickPrompts': '快捷提示词',
        'create.quickPromptsPlaceholder': '帮我搭一套设计规范',
        'create.quickPromptsHint': '每行一条，最多 6 条。',
        'create.role': 'role.md 角色提示词 *',
        'create.roleHint': '支持 Markdown；会作为该专家的系统角色提示注入会话。',
        'create.rolePlaceholder': '你是一位……',
        'create.skillsHint': '每个技能写入 skills/<name>/SKILL.md；也可以添加本机技能目录，创建后一起导入。',
        'create.addSkillPath': '添加技能目录',
        'create.pendingSkillPaths': '创建后导入的技能目录',
        'create.avatar': '头像',
        'create.avatarHint': 'PNG / JPG / WebP，建议 256×256，最大 2 MB。',
        'create.avatarPick': '选择图片',
        'create.avatarClear': '移除头像',
        'create.avatarInvalid': '头像需为 PNG / JPG / WebP 且不超过 2 MB。',
        'create.submit': '创建专家',
        'create.submitting': '创建中…',
        'create.done': '已创建专家「{name}」',
        'create.failed': '创建失败：{message}',
        'create.requiredName': '请填写显示名。',
        'create.requiredDescription': '请填写一句话简介。',
        'create.requiredRole': '请填写角色提示词。',
        'create.idInvalid': 'ID 只能包含小写字母、数字与连字符。',

        'import.title': '导入专家',
        'import.subtitle': '本地文件夹、压缩包或 .md 可以直接导入；网页与在线内容交给 AI 整理更省事。',
        'import.aiTitle': '让 AI 帮我创建专家',
        'import.aiBody': '不用填表：直接用自然语言描述你要的专家——名字、职业、语气、擅长什么、需要哪些能力或技能。AI 会先读取《DSH 专家创作规范》，再生成 role.md 与必要的技能并写入专家库。',
        'import.aiStep1': '描述专家：名字、职业、服务对象、语气与边界。',
        'import.aiStep2': '说明能力：典型任务、工作流程、输出格式、需要哪些技能。',
        'import.aiStep3': 'AI 按规范生成 role.md 与 SKILL.md，并创建专家。',
        'import.aiStep4': '确认后可直接在会话里启用，或继续让 AI 修改。',
        'import.aiSpecHint': '规范会约束：身份/流程/输出格式/质量检查/边界；技能只在确有可复用流程时创建。',
        'import.aiExample': '例如：创建一个「周报助手」，帮我把零散工作记录整理成结构化周报，语气简洁，输出 Markdown 表格，并给我一个“周报检查清单”技能。',
        'import.aiCopy': '复制示例指令',
        'import.aiCopied': '已复制，发给 AI 即可',
        'import.aiTemplate': '请帮我创建一个专家：\n\n名字：\n职业：\n语气：\n擅长：\n需要的能力/技能：\n\n请先按 DSH 专家创作规范设计 role.md 和必要的技能，再创建；创建后告诉我如何启用。',
        'import.pathLabel': '高级：从本机路径导入',
        'import.pathPlaceholder': 'D:\\Experts\\my-expert 或 ~/Downloads/expert.zip',
        'import.pathButton': '从路径导入',
        'import.working': '导入中…',
        'import.done': '导入完成：新增 {n} 个专家',
        'import.failed': '导入失败：{message}',
        'import.emptyPath': '请输入本地路径。',
        'import.result': '导入结果',
        'import.resultNew': '新增 {n} 个专家',
        'import.warnings': '提示（{n}）',
        'import.none': '没有导入任何专家。',

        'pack.title': '专家包',
        'pack.subtitle': '把已安装的专家打包成一个 zip；这个包可以直接导入，也能带到另一台装了本插件的 DSH 上。',
        'pack.exportLabel': '导出',
        'pack.exportAll': '导出全部（{n}）',
        'pack.exportProject': '导出项目专家（{n}）',
        'pack.exportOne': '已导出「{name}」',
        'pack.exporting': '导出中…',
        'pack.exported': '已导出 {n} 个专家：{name}',
        'pack.exportSkipped': '（另有 {n} 个已跳过）',
        'pack.exportEmpty': '还没有可导出的专家。',
        'pack.noWorkspace': '请先在上方选择项目工作区，再导出/导入项目专家。',
        'pack.exportFailed': '导出失败：{message}',
        'pack.cardHint': '把这个专家打包成 zip 导出',
        'pack.importTarget': '导入到',
        'pack.importLabel': '导入专家包',
        'pack.importHint': '支持 ZIP、.tar.gz 和 .md（最多 48 MiB）。同 ID 的专家会跳过。',
        'pack.importButton': '导入专家包',
        'pack.importGlobal': '导入到全局',
        'pack.importProject': '导入到所选项目',
        'pack.importing': '导入中…',
        'pack.importDone': '导入完成：新增 {n} 个专家',
        'pack.importSkipped': '保留了 {n} 个同 ID 的专家。',
        'pack.importTooLarge': '文件不能超过 48 MiB。',
        'pack.importFailed': '导入失败：{message}',
        'pack.importEmpty': '请先选择专家包文件。',
        'pack.importPartial': '{done} 个成功，{failed} 个失败：{message}',

        'detail.title': '专家详情',
        'detail.loading': '正在读取详情…',
        'detail.loadFailed': '详情加载失败',
        'detail.skills': '技能',
        'detail.noSkills': '这个专家没有附带技能。',
        'detail.skillChars': '{n} 字',
        'detail.expand': '展开',
        'detail.collapse': '收起',
        'detail.quickPrompts': '快捷提示词',
        'detail.role': '角色提示词（role.md）',
        'detail.noRole': '这个专家还没有角色提示词。',
        'detail.roleChars': '共 {n} 字',
        'detail.use': '在会话中使用',
        'detail.useDone': '已切换到「{name}」',
        'detail.useFailed': '切换失败：{message}',
        'detail.noSession': '当前没有可用会话：请到输入框旁的专家胶囊切换。',
        'detail.notInstalled': '市场里的专家需要先导入，才能在会话中使用。',
        'detail.meta': '来源：{label}',
        'detail.category': '分类：{label}',
        'detail.noDescription': '（这个专家还没有简介）',

        'edit.title': '编辑专家',
        'edit.subtitle': '修改会立即写入本机专家文件夹。',
        'edit.save': '保存',
        'edit.saving': '保存中…',
        'edit.done': '已保存「{name}」',
        'edit.failed': '保存失败：{message}',
        'edit.loadFailed': '读取专家信息失败',
        'edit.roleHint': '修改后覆盖 role.md；清空则保持原角色提示词不变。',
        'edit.avatarKeep': '不选择则保留当前头像。',
        'edit.skillsTitle': '技能（skills）',
        'edit.skillsHint': '每个技能写入 skills/<name>/SKILL.md；改名会重建目录（原资源文件会丢失）。',
        'edit.skillsEmpty': '这个专家还没有技能，可以手动添加或从目录导入。',
        'skill.untitled': '未命名技能',
        'skill.noContent': '暂无内容',
        'skill.nameLabel': '技能名',
        'skill.chars': '{n} 字',
        'edit.skillNamePlaceholder': 'skill 名称（kebab-case）',
        'edit.skillContentPlaceholder': 'SKILL.md 内容（Markdown）',
        'edit.addSkill': '添加技能',
        'edit.skillInvalid': '技能名和内容都不能为空。',
        'edit.skillPathPlaceholder': '技能目录 / 包含多个技能的父目录 / 单个 .md 路径',
        'edit.skillImport': '从目录导入技能',
        'edit.skillImporting': '导入中…',
        'edit.skillImported': '技能已导入',
        'edit.skillImportFailed': '导入技能失败：{message}',
        'edit.skillsAiHint': '想加技能也可以直接对 AI 说：“给「{name}」加一个技能，内容是…”。',
        'edit.skillManual': '高级：手动输入技能路径',
        'edit.skillManualHint': '技能不在扫描范围内时，可粘贴技能目录、包含多个技能的父目录或单个 .md 路径。',
        'skillPicker.choose': '从本机技能库选择',
        'skillPicker.title': '从本机技能库选择',
        'skillPicker.subtitle': '自动扫描本机 DSH、Claude Code、Codex、Cursor 等技能目录；选中后导入到当前专家。',
        'skillPicker.search': '搜索技能名、描述或路径…',
        'skillPicker.allSources': '全部来源',
        'skillPicker.refresh': '重新扫描',
        'skillPicker.loading': '正在扫描本机技能…',
        'skillPicker.failed': '扫描失败：{message}',
        'skillPicker.empty': '没有找到本机技能。',
        'skillPicker.emptyHint': '把技能放到 ~/.dsh/skills 或 ~/.agents/skills 后点「重新扫描」。',
        'skillPicker.noMatch': '没有匹配的技能。',
        'skillPicker.noMatchHint': '换个关键词，或把来源切回「全部来源」。',
        'skillPicker.noDescription': '（没有描述）',
        'skillPicker.selected': '已选 {n} 个',
        'skillPicker.import': '导入所选技能',
        'skillPicker.importing': '导入中…',
        'skillPicker.cancel': '取消',
        'skillPicker.close': '关闭',
        'skillPicker.added': '已添加',
        'skillPicker.project': '项目',
        'skillPicker.global': '全局',
        'skillPicker.importDone': '已导入 {n} 个技能',
        'skillPicker.importPartial': '已导入 {done} 个，失败 {failed} 个：{message}',
        'studio.editHint': '修改后点「保存修改」生效；技能同样可以增删或从本机技能库选择。',
        'studio.thisExpert': '这位专家',
        'studio.aiEditHint': '也可以不在这里改：直接在对话里对 AI 说“把「{name}」的职业改成…”“给「{name}」加一个技能…”，AI 会调用 expert_manage 完成。',
        'studio.previewHint': '这是 WorkBuddy 市场里的专家；导入到专家库后即可编辑和使用。',
        'studio.save': '保存修改',
        'studio.saving': '保存中…',
        'studio.saved': '已保存',
        'studio.use': '在会话中使用',
        'studio.import': '导入到专家库',
        'studio.changeAvatar': '换头像',
        'studio.skillsCount': '{n} 个技能',
        'studio.roleChars': '{n} 字角色',
        'studio.source': '来源：{label}',
        'studio.category': '分类：{label}',
        'studio.readonly': '只读预览',
        'studio.unsaved': '未保存修改',
        'studio.delete': '删除专家',
        'studio.confirmDelete': '确认删除？',
        'studio.migrateToProject': '迁移到项目',
        'studio.migrateToGlobal': '迁移到全局',
        'studio.migrateToProjectHint': '把这位全局专家整体移动到所选项目，之后只在那个项目里可见。',
        'studio.migrateToGlobalHint': '把这位项目专家整体移动到全局专家库，所有项目都可使用。',
        'studio.migrateConfirm': '确认迁移',
        'studio.migrateCancel': '取消',
        'studio.migrating': '迁移中…',
        'studio.sectionProfile': '基本资料',
        'trash.title': '回收站',
        'trash.hint': '删除的专家会先移到这里，可随时恢复。',
        'trash.restore': '恢复',
        'trash.restoring': '恢复中…',
        'trash.purge': '永久删除',
        'trash.confirmPurge': '确认永久删除？',
        'trash.purged': '已永久删除「{name}」',
        'trash.purgeFailed': '永久删除失败：{message}',
        'trash.deletedAt': '删除于 {time}',
        'trash.empty': '回收站是空的。',
        'trash.restored': '已恢复「{name}」',
        'trash.restoreFailed': '恢复失败：{message}',

        'capsule.label': '专家',
        'capsule.title': '切换当前会话的专家',
        'capsule.noSession': '先创建会话',
        'capsule.openCenter': '在 设置 → 专家中心 管理专家',
        'capsule.aiEditHint': '也可以直接在对话里让 AI 改专家：改职业、改角色提示词、加技能。',
        'capsule.search': '搜索专家…',
        'capsule.list': '专家列表',
        'capsule.global': '全局专家',
        'capsule.project': '项目专家',
        'capsule.current': '当前',
        'capsule.none': '不用专家',
        'capsule.switchDone': '已切换到「{name}」',
        'capsule.switchFailed': '切换失败：{message}',
        'capsule.empty': '还没有安装专家',
        'capsule.emptyHint': '去 设置 → 专家中心 导入或新建。',
        'capsule.noMatch': '没有匹配的专家。',
        'capsule.loading': '加载中…',
        'capsule.loadFailed': '加载失败：{message}',
        'capsule.retry': '重试',

        'common.unknown': '未知错误'
      },
      en: {
        'page.label': 'Expert Center',
        'page.title': 'Expert Center',
        'page.subtitle': 'Manage local experts in one place: import WorkBuddy experts, create your own, and switch roles and skills per session.',
        'page.aiEditHint': 'You can also edit experts by talking to the AI, e.g. “Change 像素君’s profession to UI engineer” or “Add a design-review checklist skill to 像素君”.',
        'page.countInstalled': 'Installed {n}',
        'page.countAvailable': 'Market {n}',
        'page.countUpdatable': 'Updates {n}',
        'page.refresh': 'Refresh',
        'page.refreshing': 'Refreshing…',
        'page.retry': 'Retry',
        'page.close': 'Close',
        'page.cancel': 'Cancel',
        'page.delete': 'Delete',
        'page.edit': 'Edit',
        'page.detail': 'Details',
        'page.update': 'Update',
        'page.import': 'Import',
        'page.export': 'Export',
        'page.busy': 'Working…',
        'page.loading': 'Loading…',
        'page.loadFailed': 'Failed to load',

        'tab.installed': 'Installed',
        'tab.market': 'WorkBuddy Market',
        'tab.create': 'AI Add',

        'search.placeholder': 'Search name, profession, or tag…',
        'search.label': 'Search experts',
        'category.label': 'Filter by category',
        'category.all': 'All categories',
        'category.none': 'Uncategorized',
        'sort.label': 'Sort by',
        'sort.order': 'Default order',
        'sort.name': 'By name',
        'matches': '{n} experts match',

        'installed.emptyTitle': 'No experts installed yet',
        'installed.emptyTip': 'Import ready-made experts from the WorkBuddy market, or create your own expert.',
        'installed.emptyAction': 'Browse the market',
        'installed.noMatchTitle': 'No matching experts',
        'installed.noMatchTip': 'Try another keyword, or clear the current search and category filters.',
        'installed.clearFilters': 'Clear filters',
        'installed.skills': '{n} skills',
        'installed.noSkills': 'No skills',
        'installed.roleChars': '{n} chars',
        'installed.updatable': 'Update available',
        'installed.broken': 'Broken',
        'installed.confirmDelete': 'Confirm delete',
        'library.global': 'Global',
        'library.project': 'Project',
        'library.all': 'All',
        'library.filterLabel': 'Expert scope',
        'library.workspace': 'Workspace',
        'library.selectWorkspace': 'Select a workspace…',
        'library.noWorkspaces': 'No registered workspaces yet. Add one in the sidebar first.',
        'workspace.unavailable': 'Directory unavailable',
        'installed.deleteHint': 'Moved to the recycle bin; you can restore it below.',
        'installed.deleteDone': 'Deleted “{name}”',
        'installed.updateOneDone': 'Updated “{name}”',
        'installed.importOneDone': 'Imported “{name}”',
        'installed.actionFailed': 'Action failed: {message}',

        'market.title': 'WorkBuddy Market',
        'market.subtitle': 'Scans the WorkBuddy expert directory; updating overwrites the local copy with the source expert.',
        'market.sourceLabel': 'Source directory',
        'market.sourceMissing': 'Source directory not found',
        'market.sourceMissingHint': 'No expert directory was found at this path. Make sure WorkBuddy is installed, or check expert-hub’s sourcePath configuration.',
        'market.importAll': 'Import all ({n})',
        'market.updateAll': 'Update all ({n})',
        'market.emptyTitle': 'No experts in the market yet',
        'market.emptyTip': 'No WorkBuddy experts were found. Install some experts, then click Refresh to rescan.',
        'market.noMatchTitle': 'No matching experts',
        'market.noMatchTip': 'Try another keyword or category.',
        'market.refreshed': 'Rescanned the source directory',
        'market.warningsToggle': 'Scan notices ({n})',
        'market.partialFailed': '{done} succeeded, {failed} failed',
        'market.importDone': 'Imported {n} experts',
        'market.updateDone': 'Updated {n} experts',
        'market.importFailed': 'Import failed: {message}',

        'create.title': 'Create an expert',
        'create.subtitle': 'Fill in the role prompt and metadata; once saved you can switch to it from the session capsule.',
        'create.aiEditHint': 'After creating it, you can keep refining it in chat: change the role prompt, add skills, adjust the profession or boundaries.',
        'create.displayName': 'Display name *',
        'create.displayNamePlaceholder': 'e.g. Sam',
        'create.id': 'Expert ID',
        'create.idHint': 'Lowercase letters, digits, and hyphens; leave blank to generate automatically.',
        'create.profession': 'Profession / title',
        'create.professionPlaceholder': 'e.g. UI Designer',
        'create.description': 'Short description *',
        'create.descriptionPlaceholder': 'What is this expert good at?',
        'create.tags': 'Tags',
        'create.tagsPlaceholder': 'UI design, design systems',
        'create.tagsHint': 'Comma-separated, up to 8.',
        'create.quickPrompts': 'Quick prompts',
        'create.quickPromptsPlaceholder': 'Help me set up a design system',
        'create.quickPromptsHint': 'One per line, up to 6.',
        'create.role': 'role.md prompt *',
        'create.roleHint': 'Markdown supported; injected into the session as this expert’s system role prompt.',
        'create.rolePlaceholder': 'You are…',
        'create.skillsHint': 'Each skill becomes skills/<name>/SKILL.md; you can also queue local skill folders to import after creation.',
        'create.addSkillPath': 'Queue skill folder',
        'create.pendingSkillPaths': 'Skill folders to import after creation',
        'create.avatar': 'Avatar',
        'create.avatarHint': 'PNG, JPG, or WebP; 256×256 recommended; max 2 MB.',
        'create.avatarPick': 'Choose image',
        'create.avatarClear': 'Remove avatar',
        'create.avatarInvalid': 'The avatar must be a PNG, JPG, or WebP under 2 MB.',
        'create.submit': 'Create expert',
        'create.submitting': 'Creating…',
        'create.done': 'Created expert “{name}”',
        'create.failed': 'Create failed: {message}',
        'create.requiredName': 'Please enter a display name.',
        'create.requiredDescription': 'Please enter a short description.',
        'create.requiredRole': 'Please enter the role prompt.',
        'create.idInvalid': 'The ID may only contain lowercase letters, digits, and hyphens.',

        'import.title': 'Import experts',
        'import.subtitle': 'Import a local folder, archive, or .md directly; let the AI organize web pages and online content.',
        'import.aiTitle': 'Let the AI create the expert',
        'import.aiBody': 'No form needed: describe the expert in natural language — name, profession, tone, what it should be good at, and which capabilities or skills it needs. The AI reads the DSH expert authoring standard first, then generates role.md and any necessary skills and writes the expert.',
        'import.aiStep1': 'Describe the expert: name, profession, audience, tone, and boundaries.',
        'import.aiStep2': 'Describe capabilities: typical tasks, workflow, output format, and skills.',
        'import.aiStep3': 'The AI generates role.md and SKILL.md files following the standard, then creates the expert.',
        'import.aiStep4': 'Use it in the session, or keep refining it through the AI.',
        'import.aiSpecHint': 'The standard covers identity, workflow, output format, quality checklist, and boundaries; skills are only created for genuinely reusable procedures.',
        'import.aiExample': 'e.g. Create a “weekly report assistant” that turns scattered work notes into a structured weekly report, concise tone, Markdown tables, plus a “weekly checklist” skill.',
        'import.aiCopy': 'Copy example prompt',
        'import.aiCopied': 'Copied — send it to the AI',
        'import.aiTemplate': 'Please create an expert for me:\n\nName:\nProfession:\nTone:\nWhat it should be good at:\nCapabilities / skills needed:\n\nFollow the DSH expert authoring standard to design role.md and any necessary skills first, then create it; tell me how to activate it afterwards.',
        'import.pathLabel': 'Advanced: import from local path',
        'import.pathPlaceholder': 'D:\\Experts\\my-expert or ~/Downloads/expert.zip',
        'import.pathButton': 'Import from path',
        'import.working': 'Importing…',
        'import.done': 'Import complete: {n} new experts',
        'import.failed': 'Import failed: {message}',
        'import.emptyPath': 'Enter a local path.',
        'import.result': 'Import result',
        'import.resultNew': '{n} new experts',
        'import.warnings': 'Notices ({n})',
        'import.none': 'No experts were imported.',

        'pack.title': 'Expert pack',
        'pack.subtitle': 'Pack installed experts into one zip; import that zip back here or carry it to another DSH that has this plugin.',
        'pack.exportLabel': 'Export',
        'pack.exportAll': 'Export all ({n})',
        'pack.exportProject': 'Export project experts ({n})',
        'pack.exportOne': 'Exported “{name}”',
        'pack.exporting': 'Exporting…',
        'pack.exported': 'Exported {n} experts: {name}',
        'pack.exportSkipped': '({n} skipped)',
        'pack.exportEmpty': 'No experts to export yet.',
        'pack.noWorkspace': 'Pick a project workspace above first, then export or import project experts.',
        'pack.exportFailed': 'Export failed: {message}',
        'pack.cardHint': 'Pack this expert into a zip',
        'pack.importTarget': 'Import into',
        'pack.importLabel': 'Import an expert pack',
        'pack.importHint': 'Choose a ZIP, .tar.gz or .md file (up to 48 MiB). Existing expert IDs are skipped.',
        'pack.importButton': 'Import pack',
        'pack.importGlobal': 'Import to global library',
        'pack.importProject': 'Import to selected project',
        'pack.importing': 'Importing…',
        'pack.importDone': 'Imported {n} experts',
        'pack.importSkipped': 'Kept {n} experts with matching IDs.',
        'pack.importTooLarge': 'Choose a file no larger than 48 MiB.',
        'pack.importFailed': 'Import failed: {message}',
        'pack.importEmpty': 'Choose a pack file first.',
        'pack.importPartial': '{done} succeeded, {failed} failed: {message}',

        'detail.title': 'Expert details',
        'detail.loading': 'Loading details…',
        'detail.loadFailed': 'Failed to load details',
        'detail.skills': 'Skills',
        'detail.noSkills': 'This expert has no bundled skills.',
        'detail.skillChars': '{n} chars',
        'detail.expand': 'Expand',
        'detail.collapse': 'Collapse',
        'detail.quickPrompts': 'Quick prompts',
        'detail.role': 'Role prompt (role.md)',
        'detail.noRole': 'This expert has no role prompt yet.',
        'detail.roleChars': '{n} chars total',
        'detail.use': 'Use in this session',
        'detail.useDone': 'Switched to “{name}”',
        'detail.useFailed': 'Switch failed: {message}',
        'detail.noSession': 'No session is available here — switch from the expert capsule next to the composer.',
        'detail.notInstalled': 'Import this market expert before using it in a session.',
        'detail.meta': 'Source: {label}',
        'detail.category': 'Category: {label}',
        'detail.noDescription': '(This expert has no description yet.)',

        'edit.title': 'Edit expert',
        'edit.subtitle': 'Changes are written to the local expert folder immediately.',
        'edit.save': 'Save',
        'edit.saving': 'Saving…',
        'edit.done': 'Saved “{name}”',
        'edit.failed': 'Save failed: {message}',
        'edit.loadFailed': 'Failed to load expert data',
        'edit.roleHint': 'Replaces role.md when changed; leave empty to keep the current role prompt.',
        'edit.avatarKeep': 'Leaves the current avatar unchanged when empty.',
        'edit.skillsTitle': 'Skills',
        'edit.skillsHint': 'Each skill becomes skills/<name>/SKILL.md; renaming rebuilds the folder (extra resource files are lost).',
        'edit.skillsEmpty': 'This expert has no skills yet — add one or import from a folder.',
        'skill.untitled': 'Untitled skill',
        'skill.noContent': 'No content yet',
        'skill.nameLabel': 'Skill name',
        'skill.chars': '{n} chars',
        'edit.skillNamePlaceholder': 'skill name (kebab-case)',
        'edit.skillContentPlaceholder': 'SKILL.md content (Markdown)',
        'edit.addSkill': 'Add skill',
        'edit.skillInvalid': 'A skill needs both a name and content.',
        'edit.skillPathPlaceholder': 'Skill folder / parent of several skills / single .md path',
        'edit.skillImport': 'Import skill from path',
        'edit.skillImporting': 'Importing…',
        'edit.skillImported': 'Skill imported',
        'edit.skillImportFailed': 'Skill import failed: {message}',
        'edit.skillsAiHint': 'You can also add a skill by asking the AI: “Add a skill to 像素君 that …”.',
        'edit.skillManual': 'Advanced: enter a skill path',
        'edit.skillManualHint': 'If a skill is outside the scanned roots, paste a skill folder, a parent folder of several skills, or a single .md path.',
        'skillPicker.choose': 'Choose from local skills',
        'skillPicker.title': 'Choose local skills',
        'skillPicker.subtitle': 'Scans the skill folders used by DSH, Claude Code, Codex, Cursor and other agents; selected skills are copied into this expert.',
        'skillPicker.search': 'Search skill name, description, or path…',
        'skillPicker.allSources': 'All sources',
        'skillPicker.refresh': 'Rescan',
        'skillPicker.loading': 'Scanning local skills…',
        'skillPicker.failed': 'Scan failed: {message}',
        'skillPicker.empty': 'No local skills found.',
        'skillPicker.emptyHint': 'Put skills under ~/.dsh/skills or ~/.agents/skills, then press “Rescan”.',
        'skillPicker.noMatch': 'No matching skills.',
        'skillPicker.noMatchHint': 'Try another keyword, or switch the source back to “All sources”.',
        'skillPicker.noDescription': '(no description)',
        'skillPicker.selected': '{n} selected',
        'skillPicker.import': 'Import selected',
        'skillPicker.importing': 'Importing…',
        'skillPicker.cancel': 'Cancel',
        'skillPicker.close': 'Close',
        'skillPicker.added': 'Added',
        'skillPicker.project': 'Project',
        'skillPicker.global': 'Global',
        'skillPicker.importDone': 'Imported {n} skill(s)',
        'skillPicker.importPartial': 'Imported {done}, failed {failed}: {message}',
        'studio.editHint': 'Edits apply when you press “Save changes”; skills can be added, removed, or picked from the local skill library.',
        'studio.thisExpert': 'this expert',
        'studio.aiEditHint': 'You can also edit this expert in chat: tell the AI “Change {name}’s profession to …” or “Add a skill to {name} …”; it will use expert_manage.',
        'studio.previewHint': 'This expert lives in the WorkBuddy marketplace; import it into the expert library to edit and use it.',
        'studio.save': 'Save changes',
        'studio.saving': 'Saving…',
        'studio.saved': 'Saved',
        'studio.use': 'Use in this session',
        'studio.import': 'Import to library',
        'studio.changeAvatar': 'Change avatar',
        'studio.skillsCount': '{n} skills',
        'studio.roleChars': '{n} chars',
        'studio.source': 'Source: {label}',
        'studio.category': 'Category: {label}',
        'studio.readonly': 'Read-only preview',
        'studio.unsaved': 'Unsaved changes',
        'studio.delete': 'Delete expert',
        'studio.confirmDelete': 'Confirm delete?',
        'studio.migrateToProject': 'Move to project',
        'studio.migrateToGlobal': 'Move to global',
        'studio.migrateToProjectHint': 'Move this global expert into the selected project. It will only appear there.',
        'studio.migrateToGlobalHint': 'Move this project expert into the global library so every project can use it.',
        'studio.migrateConfirm': 'Move',
        'studio.migrateCancel': 'Cancel',
        'studio.migrating': 'Moving…',
        'studio.sectionProfile': 'Profile',
        'trash.title': 'Trash',
        'trash.hint': 'Deleted experts are moved here first and can be restored.',
        'trash.restore': 'Restore',
        'trash.restoring': 'Restoring…',
        'trash.purge': 'Delete forever',
        'trash.confirmPurge': 'Delete forever?',
        'trash.purged': 'Permanently deleted “{name}”',
        'trash.purgeFailed': 'Permanent delete failed: {message}',
        'trash.deletedAt': 'Deleted {time}',
        'trash.empty': 'Trash is empty.',
        'trash.restored': 'Restored “{name}”',
        'trash.restoreFailed': 'Restore failed: {message}',

        'capsule.label': 'Expert',
        'capsule.title': 'Switch the expert for this session',
        'capsule.noSession': 'Create a session first',
        'capsule.openCenter': 'Manage experts in Settings → Expert Center',
        'capsule.aiEditHint': 'You can also edit experts in chat: change the profession, role prompt, or add skills.',
        'capsule.search': 'Search experts…',
        'capsule.list': 'Expert list',
        'capsule.global': 'Global experts',
        'capsule.project': 'Project experts',
        'capsule.current': 'Current',
        'capsule.none': 'No expert',
        'capsule.switchDone': 'Switched to “{name}”',
        'capsule.switchFailed': 'Switch failed: {message}',
        'capsule.empty': 'No experts installed',
        'capsule.emptyHint': 'Import or create one in Settings → Expert Center.',
        'capsule.noMatch': 'No matching experts.',
        'capsule.loading': 'Loading…',
        'capsule.loadFailed': 'Load failed: {message}',
        'capsule.retry': 'Retry',

        'common.unknown': 'Unknown error'
      }
    }

    /** fallback 翻译：zh 字典 → key，带 {placeholder} 插值。 */
    function fallbackT (key, params) {
      var template = DICTS.zh[key] !== undefined ? DICTS.zh[key] : key
      return interpolate(template, params)
    }

    function interpolate (template, params) {
      if (params === undefined || params === null) return template
      return String(template).replace(/\{(\w+)\}/g, function (whole, name) {
        return params[name] !== undefined ? String(params[name]) : whole
      })
    }

    /** 同源 JSON fetch；把宿主的错误体展开为可读 Error（保留 status/code）。 */
    function api (path, options) {
      var init = Object.assign({ credentials: 'same-origin' }, options || {})
      return fetch(path, init).then(function (response) {
        return response.json().catch(function () { return {} }).then(function (body) {
          if (!response.ok) {
            var error = new Error(errorMessageOf(body, response.status))
            error.status = response.status
            if (body !== null && typeof body === 'object' && body.error !== null &&
              typeof body.error === 'object' && typeof body.error.code === 'string') {
              error.code = body.error.code
            }
            throw error
          }
          return body
        })
      })
    }

    /** 宿主统一错误体 `{ ok:false, error:{ code, message } }` → 一行文案。 */
    function errorMessageOf (body, status) {
      if (body !== null && typeof body === 'object') {
        var detail = body.error
        if (typeof detail === 'string' && detail !== '') return detail
        if (detail !== null && typeof detail === 'object') {
          if (typeof detail.message === 'string' && detail.message !== '') return detail.message
          if (typeof detail.code === 'string' && detail.code !== '') return detail.code
        }
        if (typeof body.message === 'string' && body.message !== '') return body.message
      }
      return 'HTTP ' + status
    }

    /** 同源 JSON POST（mutation 唯一接受的形状）。 */
    function postJson (path, body) {
      return api(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      })
    }

    /** 一行错误文案（client 内联提示用）。 */
    function errorOf (error) {
      try {
        if (error !== null && typeof error === 'object' &&
          typeof error.message === 'string' && error.message !== '') return error.message
        return String(error)
      } catch (e) {
        return DICTS.zh['common.unknown']
      }
    }

    // ── 纯派生（同时导出给离线自检）────────────────────────────────────────

    function strOf (value) {
      return typeof value === 'string' ? value.trim() : ''
    }

    function arrOf (value) {
      return Array.isArray(value) ? value : []
    }

    function listOfStrings (value) {
      var list = arrOf(value)
      var out = []
      for (var i = 0; i < list.length; i++) {
        var text = strOf(list[i])
        if (text !== '') out.push(text)
      }
      return out
    }

    function nameOf (card) {
      if (card === null || typeof card !== 'object') return ''
      var name = strOf(card.displayName)
      return name !== '' ? name : strOf(card.id)
    }

    function professionOf (card) {
      if (card === null || typeof card !== 'object') return ''
      return strOf(card.profession) || strOf(card.professionEn)
    }

    /** Card subtitle: profession, then category, then id — never the name twice. */
    function subOf (card) {
      var profession = professionOf(card)
      var name = nameOf(card)
      if (profession !== '' && profession !== name) return profession
      var category = strOf(card !== null && typeof card === 'object' ? card.categoryLabel : '')
      if (category !== '') return category
      return strOf(card !== null && typeof card === 'object' ? card.id : '')
    }

    function firstGlyph (name) {
      var text = strOf(name)
      if (text === '') return AVATAR_GLYPH
      var glyph = typeof Array.from === 'function' ? Array.from(text)[0] : text.charAt(0)
      return glyph === undefined || glyph === '' ? AVATAR_GLYPH : glyph
    }

    function isBroken (card) {
      return card !== null && typeof card === 'object' && strOf(card.broken) !== ''
    }

    function skillsOf (card) {
      return card !== null && typeof card === 'object' ? arrOf(card.skills) : []
    }

    /**
     * 会话 id 探测（CONTRACT §9）：props.sessionId ?? props.session?.id ??
     * props.session?.sessionId；没有会话时返回 ''（胶囊禁用）。
     */
    function sessionIdOf (props) {
      props = props || {}
      if (typeof props.sessionId === 'string' && props.sessionId.trim() !== '') return props.sessionId.trim()
      var session = props.session
      if (session !== null && typeof session === 'object') {
        if (typeof session.id === 'string' && session.id.trim() !== '') return session.id.trim()
        if (typeof session.sessionId === 'string' && session.sessionId.trim() !== '') return session.sessionId.trim()
      }
      return ''
    }

    function stateUrl (sessionId, workspace) {
      var id = strOf(sessionId)
      var ws = strOf(workspace)
      var params = []
      if (id !== '') params.push('sessionId=' + encodeURIComponent(id))
      if (ws !== '') params.push('workspace=' + encodeURIComponent(ws))
      return API_BASE + '/state' + (params.length === 0 ? '' : '?' + params.join('&'))
    }

    function detailUrl (id, scope, library, sessionId, workspace) {
      var actualScope = scope === 'workbuddy' ? 'workbuddy' : 'installed'
      var project = library === 'project' ? 'project' : 'global'
      var ws = strOf(workspace)
      return API_BASE + '/detail?id=' + encodeURIComponent(strOf(id)) + '&scope=' + actualScope +
        (project === 'project'
          ? '&library=project&sessionId=' + encodeURIComponent(strOf(sessionId)) +
            (ws !== '' ? '&workspace=' + encodeURIComponent(ws) : '')
          : '')
    }

    function fetchState (sessionId, workspace) {
      return api(stateUrl(sessionId, workspace))
    }

    /** 导出接口地址：ids 为空表示导出该库里的全部专家。 */
    function exportUrl (ids, library, sessionId, workspace) {
      var list = arrOf(ids).map(function (id) { return strOf(id) }).filter(function (id) { return id !== '' })
      var params = []
      if (list.length > 0) params.push('ids=' + encodeURIComponent(list.join(',')))
      if (library === 'project') {
        params.push('library=project')
        params.push('sessionId=' + encodeURIComponent(strOf(sessionId)))
        var ws = strOf(workspace)
        if (ws !== '') params.push('workspace=' + encodeURIComponent(ws))
      }
      return API_BASE + '/export' + (params.length === 0 ? '' : '?' + params.join('&'))
    }

    /** 从响应头里取回文件名；拿不到就退化成 experts.zip。 */
    function packFileNameOf (response, fallback) {
      var header = ''
      try {
        header = typeof response.headers.get === 'function' ? strOf(response.headers.get('content-disposition')) : ''
      } catch (error) {
        header = ''
      }
      var encoded = /filename\*=UTF-8''([^;]+)/i.exec(header)
      if (encoded !== null) {
        try { return decodeURIComponent(encoded[1]) } catch (error) { /* fall through */ }
      }
      var plain = /filename="([^"]+)"/i.exec(header)
      if (plain !== null) return plain[1]
      return strOf(fallback) !== '' ? strOf(fallback) : 'experts.zip'
    }

    /** 把一个 Blob 交给浏览器存盘（同源下载，不打断当前页面）。 */
    function saveBlob (blob, filename) {
      var url = URL.createObjectURL(blob)
      var anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      anchor.rel = 'noopener'
      anchor.style.display = 'none'
      document.body.appendChild(anchor)
      anchor.click()
      document.body.removeChild(anchor)
      setTimeout(function () { URL.revokeObjectURL(url) }, 10000)
    }

    /** 读本地文件为 base64（data URL 去掉前缀），交给 host 解压。 */
    function readFileBase64 (file) {
      return new Promise(function (resolve, reject) {
        var reader = new FileReader()
        reader.onerror = function () { reject(new Error('读取文件失败')) }
        reader.onload = function () {
          var text = strOf(reader.result)
          var comma = text.indexOf(',')
          resolve(comma < 0 ? text : text.slice(comma + 1))
        }
        reader.readAsDataURL(file)
      })
    }

    /** 列表 payload 里的一张卡表；非法条目直接丢弃，渲染不因脏数据崩溃。 */
    function cardsOf (payload, key) {
      if (payload === null || typeof payload !== 'object') return []
      var list = payload[key]
      if (!Array.isArray(list)) return []
      var out = []
      for (var i = 0; i < list.length; i++) {
        var card = list[i]
        if (card !== null && typeof card === 'object' && strOf(card.id) !== '') out.push(card)
      }
      return out
    }

    function compareNames (a, b) {
      var an = nameOf(a)
      var bn = nameOf(b)
      if (typeof an.localeCompare === 'function') return an.localeCompare(bn, 'zh-CN')
      return an < bn ? -1 : an > bn ? 1 : 0
    }

    /** order 升序（缺省/非法排最后），同 order 按显示名；'name' 直接按名。 */
    function sortCards (cards, sort) {
      var list = arrOf(cards).slice()
      if (sort === 'name') return list.sort(compareNames)
      return list.sort(function (a, b) {
        var ao = typeof a.order === 'number' && isFinite(a.order) ? a.order : Infinity
        var bo = typeof b.order === 'number' && isFinite(b.order) ? b.order : Infinity
        if (ao !== bo) return ao < bo ? -1 : 1
        return compareNames(a, b)
      })
    }

    function categoryOf (card) {
      if (card === null || typeof card !== 'object') return ''
      return strOf(card.category)
    }

    /** 分类选项（含未分类），标签优先用 categoryLabel，并按出现顺序。 */
    function categoriesOf (cards, t) {
      var map = {}
      var order = []
      var list = arrOf(cards)
      for (var i = 0; i < list.length; i++) {
        var raw = categoryOf(list[i])
        var key = raw === '' ? UNCATEGORIZED : raw
        if (map[key] === undefined) {
          map[key] = {
            id: key,
            label: raw === '' ? t('category.none') : (strOf(list[i].categoryLabel) || raw),
            count: 0
          }
          order.push(key)
        }
        map[key].count++
      }
      var out = []
      for (var j = 0; j < order.length; j++) out.push(map[order[j]])
      return out
    }

    /** 自由文本搜索：中文优先字段 + 英文名 + id + 标签 + 简介。 */
    function searchTextOf (card) {
      var parts = [
        nameOf(card),
        strOf(card.name),
        professionOf(card),
        strOf(card.id),
        strOf(card.description),
        strOf(card.descriptionEn),
        strOf(card.categoryLabel)
      ]
      var tags = listOfStrings(card.tags)
      for (var i = 0; i < tags.length; i++) parts.push(tags[i])
      return parts.join(' ').toLowerCase()
    }

    function filterCards (cards, query, category, sort) {
      var list = arrOf(cards)
      var keyword = strOf(query).toLowerCase()
      var out = []
      for (var i = 0; i < list.length; i++) {
        var card = list[i]
        if (category !== undefined && category !== null && category !== 'all') {
          var raw = categoryOf(card)
          var key = raw === '' ? UNCATEGORIZED : raw
          if (key !== category) continue
        }
        if (keyword !== '' && searchTextOf(card).indexOf(keyword) < 0) continue
        out.push(card)
      }
      return sortCards(out, sort)
    }

    /** normalizeText（src/format.js）：去 UTF-8 BOM、CRLF/CR → LF；非字符串按空串。 */
    function normalizeSlugText (value) {
      if (typeof value !== 'string') return ''
      var text = value.charCodeAt(0) === 0xfeff ? value.slice(1) : value
      return text.replace(/\r\n?/g, '\n')
    }

    /** FNV-1a 32-bit 的 6 位后缀，与 src/format.js 的 hashSuffix 逐位一致。 */
    function hashSuffix (text) {
      var hash = 0x811c9dc5
      var chars = typeof Array.from === 'function' ? Array.from(text) : text.split('')
      for (var i = 0; i < chars.length; i++) {
        var point = typeof chars[i].codePointAt === 'function' ? chars[i].codePointAt(0) : chars[i].charCodeAt(0)
        hash ^= point === undefined || point === null ? 0 : point
        hash = Math.imul(hash, 0x01000193) >>> 0
      }
      var hex = hash.toString(16)
      while (hex.length < 8) hex = '0' + hex
      return hex.slice(0, 6)
    }

    /**
     * 与 host（src/format.js slugify）同算法的前端预览，避免新建表单里显示的
     * id 与 host 实际生成的不一致：ASCII 段保留；显示名没有 ASCII 字母/数字时
     * 用 `expert-<fnv1a6>`（hash 按 code point 迭代 normalized 文本）。
     */
    function slugifyInput (value) {
      var normalized = normalizeSlugText(value)
      var base = normalized.toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
        .replace(/^-+|-+$/g, '')
      var parts = base.split('-')
      var ascii = []
      for (var i = 0; i < parts.length; i++) {
        var part = parts[i]
        if (part !== '' && !/^[\u4e00-\u9fff]+$/.test(part)) ascii.push(part)
      }
      var fallback = 'expert-' + hashSuffix(normalized)
      var candidate = (ascii.length > 0 ? ascii.join('-') : fallback).replace(/^-+|-+$/g, '')
      if (!ID_RE.test(candidate)) candidate = fallback
      return ID_RE.test(candidate) ? candidate : 'expert'
    }

    /** 标签输入（逗号/中文逗号/顿号/换行）→ 去重后最多 8 个。 */
    function parseTags (value) {
      var text = value === undefined || value === null ? '' : String(value)
      var parts = text.split(/[,，、\n]/)
      var seen = {}
      var out = []
      for (var i = 0; i < parts.length; i++) {
        var tag = strOf(parts[i])
        if (tag === '' || seen[tag] === true) continue
        seen[tag] = true
        out.push(tag)
      }
      return out.slice(0, 8)
    }

    /** 多行输入 → 去空行后最多 limit 条。 */
    function parseLines (value, limit) {
      var text = value === undefined || value === null ? '' : String(value)
      var lines = text.replace(/\r\n?/g, '\n').split('\n')
      var out = []
      for (var i = 0; i < lines.length; i++) {
        var line = strOf(lines[i])
        if (line !== '') out.push(line)
      }
      return out.slice(0, limit)
    }

    /** 文件 → dataURL；校验类型与体积，错误通过 message 参数回传。 */
    function readAvatarFile (file, t, done) {
      if (file === null || file === undefined) {
        done('', t('create.avatarInvalid'))
        return
      }
      if (AVATAR_TYPES.indexOf(strOf(file.type)) < 0) {
        done('', t('create.avatarInvalid'))
        return
      }
      if (typeof file.size === 'number' && file.size > AVATAR_MAX_BYTES) {
        done('', t('create.avatarInvalid'))
        return
      }
      if (typeof FileReader === 'undefined') {
        done('', t('create.avatarInvalid'))
        return
      }
      var reader = new FileReader()
      reader.onload = function () {
        var result = typeof reader.result === 'string' ? reader.result : ''
        if (result.indexOf('data:image/') !== 0) done('', t('create.avatarInvalid'))
        else done(result, '')
      }
      reader.onerror = function () { done('', t('create.avatarInvalid')) }
      reader.readAsDataURL(file)
    }

    /** 状态事件总线：apply 建一条 EventSource，两个座位各自订阅。 */
    function createStateBus () {
      var listeners = []
      return {
        subscribe: function (listener) {
          if (typeof listener !== 'function') return function () {}
          listeners.push(listener)
          return function () {
            var index = listeners.indexOf(listener)
            if (index >= 0) listeners.splice(index, 1)
          }
        },
        emit: function (payload) {
          var snapshot = listeners.slice()
          for (var i = 0; i < snapshot.length; i++) {
            try { snapshot[i](payload) } catch (error) { /* 一个订阅失败不影响其它 */ }
          }
        }
      }
    }

    /**
     * 订阅 'expert-hub/events'（text/event-stream，事件 state）。断线后 5s
     * 重连；返回的 stop() 幂等关闭连接并清掉重连定时器。
     */
    function startStateEvents (bus) {
      if (typeof EventSource === 'undefined') return function () {}
      var source = null
      var timer = null
      var closed = false

      function closeSource () {
        if (source === null) return
        try { source.close() } catch (error) { /* ignore */ }
        source = null
      }

      function scheduleReconnect () {
        if (closed || timer !== null) return
        timer = setTimeout(function () {
          timer = null
          if (!closed) connect()
        }, 5000)
      }

      function connect () {
        if (closed) return
        closeSource()
        try {
          source = new EventSource(API_BASE + '/events')
        } catch (error) {
          scheduleReconnect()
          return
        }
        source.addEventListener('state', function (event) {
          var payload = null
          try { payload = JSON.parse(event.data) } catch (error) { payload = null }
          bus.emit(payload)
        })
        source.onerror = function () {
          closeSource()
          scheduleReconnect()
        }
      }

      connect()

      return function stop () {
        closed = true
        closeSource()
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
      }
    }

    // ── 共享小组件 ─────────────────────────────────────────────────────────

    /** 头像：avatarUrl 存在且能加载就用 <img>；否则用首字/emoji 占位。 */
    function AvatarFace (props) {
      var card = props.card
      var failedState = React.useState(false)
      var failed = failedState[0]
      var setFailed = failedState[1]
      var url = card !== null && typeof card === 'object' ? strOf(card.avatarUrl) : ''
      if (url !== '' && !failed) {
        return el('img', {
          className: props.className,
          src: url,
          alt: '',
          loading: 'lazy',
          decoding: 'async',
          onError: function () { setFailed(true) }
        })
      }
      var glyph = firstGlyph(nameOf(card))
      return el('span', {
        className: props.glyphClassName !== undefined ? props.glyphClassName : props.className,
        'aria-hidden': 'true'
      }, glyph !== '' ? glyph : el(Icon, { name: 'user', size: 16 }))
    }

    /** Inline SVG icon set — replaces emoji glyphs in the UI. */
    function Icon (props) {
      var name = strOf(props.name)
      var size = typeof props.size === 'number' ? props.size : 14
      var paths = {
        close: [['M6 6l12 12'], ['M18 6L6 18']],
        search: [['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z'], ['M20 20l-4-4']],
        up: [['M12 19V5'], ['M6 11l6-6 6 6']],
        warning: [['M12 4l8.5 15h-17L12 4z'], ['M12 10v4'], ['M12 17h.01']],
        check: [['M5 12.5l4.5 4.5L19 7.5']],
        chevronDown: [['M7 10l5 5 5-5']],
        chevronRight: [['M10 7l5 5-5 5']],
        plus: [['M12 5v14'], ['M5 12h14']],
        trash: [['M5 7h14'], ['M9 7V5h6v2'], ['M7 7l1 13h8l1-13']],
        restore: [['M4 9a8 8 0 1 1 2 8'], ['M4 4v5h5']],
        user: [['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'], ['M5 20a7 7 0 0 1 14 0']],
      }
      var children = []
      var list = paths[name] !== undefined ? paths[name] : paths.close
      for (var i = 0; i < list.length; i++) {
        var d = list[i][0]
        children.push(el('path', { d: d, key: 'p:' + i }))
      }
      return el('svg', {
        className: 'eh-icon' + (props.className !== undefined ? ' ' + props.className : ''),
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true'
      }, children)
    }

    /** 通用遮罩容器：Escape / 点击遮罩关闭，focus 落到面板，锁定 body 滚动。 */
    function Overlay (props) {
      var t = props.t
      var boxRef = React.useRef(null)
      var close = props.onClose

      React.useEffect(function () {
        if (typeof document === 'undefined' || document === null) return undefined
        var onKeyDown = function (event) {
          if (event !== null && event !== undefined && event.key === 'Escape') {
            if (typeof event.stopPropagation === 'function') event.stopPropagation()
            close()
          }
        }
        document.addEventListener('keydown', onKeyDown)
        var body = document.body
        var previousOverflow = body !== null && body !== undefined ? body.style.overflow : ''
        if (body !== null && body !== undefined) body.style.overflow = 'hidden'
        return function () {
          document.removeEventListener('keydown', onKeyDown)
          if (body !== null && body !== undefined) body.style.overflow = previousOverflow
        }
      }, [])

      React.useEffect(function () {
        var box = boxRef.current
        if (box !== null && box !== undefined && typeof box.focus === 'function') box.focus()
      }, [])

      return el('div', {
        className: 'eh-overlay',
        onMouseDown: function (event) {
          if (event.target === event.currentTarget) close()
        }
      }, el('div', {
        className: props.kind === 'drawer' ? 'eh-drawer' : 'eh-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': props.title,
        tabIndex: -1,
        ref: boxRef
      },
        el('header', { className: 'eh-dialog-head' },
          el('h3', { className: 'eh-dialog-title' }, props.title),
          el('button', {
            className: 'eh-icon-btn', type: 'button',
            title: t('page.close'), 'aria-label': t('page.close'),
            onClick: close
          }, el(Icon, { name: 'close', size: 14 }))),
        el('div', { className: 'eh-dialog-body' }, props.children),
        props.footer !== undefined && props.footer !== null
          ? el('footer', { className: 'eh-dialog-foot' }, props.footer)
          : null))
    }

    /** 搜索 + 分类 + 排序工具条。 */
    function ExpertToolbar (props) {
      var t = props.t
      var categories = arrOf(props.categories)
      var categoryOptions = [el('option', { key: 'all', value: 'all' }, t('category.all'))]
      for (var i = 0; i < categories.length; i++) {
        categoryOptions.push(el('option', {
          key: categories[i].id,
          value: categories[i].id
        }, categories[i].label + '（' + categories[i].count + '）'))
      }
      return el('div', { className: 'eh-toolbar' },
        el('div', { className: 'eh-search-wrap' },
          el('span', { className: 'eh-search-icon', 'aria-hidden': 'true' }, el(Icon, { name: 'search', size: 14 })),
          el('input', {
            className: 'eh-search',
            type: 'search',
            value: props.query,
            placeholder: t('search.placeholder'),
            'aria-label': t('search.label'),
            onChange: function (event) { props.onQuery(event.target.value) }
          })),
        el('label', { className: 'eh-select-wrap' },
          el('span', { className: 'eh-sr-only' }, t('category.label')),
          el('select', {
            className: 'eh-select',
            value: props.category,
            'aria-label': t('category.label'),
            onChange: function (event) { props.onCategory(event.target.value) }
          }, categoryOptions)),
        props.showSort === true
          ? el('label', { className: 'eh-select-wrap' },
              el('span', { className: 'eh-sr-only' }, t('sort.label')),
              el('select', {
                className: 'eh-select',
                value: props.sort,
                'aria-label': t('sort.label'),
                onChange: function (event) { props.onSort(event.target.value) }
              },
                el('option', { value: 'order' }, t('sort.order')),
                el('option', { value: 'name' }, t('sort.name'))))
          : null)
    }

    /** 空态（含可选行动按钮）。 */
    function EmptyState (props) {
      return el('div', { className: 'eh-empty' },
        el('span', { className: 'eh-empty-face', 'aria-hidden': 'true' }, props.face !== undefined ? props.face : el(Icon, { name: 'user', size: 22 })),
        el('p', { className: 'eh-empty-title' }, props.title),
        el('p', { className: 'eh-empty-tip' }, props.tip),
        props.actionLabel !== undefined && props.actionLabel !== null
          ? el('button', {
              className: 'eh-btn', type: 'button',
              onClick: props.onAction
            }, props.actionLabel)
          : null)
    }

    function skeletonGrid () {
      var cards = []
      for (var i = 0; i < 6; i++) cards.push(el('div', { className: 'eh-skel-card', key: i }))
      return el('div', { className: 'eh-skel-grid', 'aria-hidden': 'true' }, cards)
    }

    /** 扫描 warnings 折叠盒。 */
    function WarningsBox (props) {
      var t = props.t
      var openState = React.useState(false)
      var open = openState[0]
      var setOpen = openState[1]
      var warnings = arrOf(props.warnings)
      if (warnings.length === 0) return null
      var items = []
      for (var i = 0; i < warnings.length; i++) {
        items.push(el('li', { key: i }, String(warnings[i])))
      }
      return el('div', { className: 'eh-warns' },
        el('button', {
          className: 'eh-warns-toggle', type: 'button',
          'aria-expanded': open ? 'true' : 'false',
          onClick: function () { setOpen(!open) }
        },
          el('span', { className: 'eh-warns-caret', 'aria-hidden': 'true' }, el(Icon, { name: open ? 'chevronDown' : 'chevronRight', size: 12 })),
          t('market.warningsToggle', { n: warnings.length })),
        open ? el('ul', { className: 'eh-warns-list' }, items) : null)
    }

    function welcomeValues (card) {
      var labels = card.quickLabels || []
      return { intro: strOf(card.initPrompt), once: !!card.welcomeOnce, send: !!card.quickSend,
        rows: listOfStrings(card.quickPrompts).map(function (text, i) {
          return { label: labels[i] === '·' ? '' : labels[i] || '', text: text }
        }) }
    }

    function welcomePayload (values) {
      var w = values.welcome || welcomeValues({})
      var rows = w.rows.filter(function (r) { return r.text.trim() })
      return { initPrompt: w.intro.trim(), welcomeOnce: w.once, quickSend: w.send,
        quickLabels: rows.map(function (r) { return r.label.trim() || r.text.trim() }),
        quickPrompts: rows.map(function (r) { return r.text.trim() }) }
    }

    function welcomeIcon (key, size) {
      var paths = {
        down: 'M6 9l6 6 6-6', up: 'M6 15l6-6 6 6', plus: 'M5 12h14M12 5v14',
        trash: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
        video: 'M4 5h16v14H4zM10 9l5 3-5 3z',
        note: 'M5 3h14v18H5zM8 7h8M8 11h8M8 15h4',
        mic: 'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v3M9 21h6',
        write: 'M4 20l1-5L17 3l4 4L9 19zM14 6l4 4M13 20h7',
        search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
        script: 'M4 3h16v18H4zM4 8h16M8 3l3 5m3-5 3 5M10 12l4 2.5-4 2.5z',
        chat: 'M4 4h16v13H10l-6 4zM8 9h8M8 13h5',
        spark: 'M10 3Q10 12 2 13Q10 13 10 22Q11 13 19 13Q11 12 10 3ZM19 2v6M16 5h6'
      }
      return el('svg', { width: size || 16, height: size || 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, el('path', { d: paths[key] || paths.spark }))
    }

    function promptIcon (label) {
      if (/大字报|海报/.test(label)) return 'note'
      if (/口播|出镜/.test(label)) return 'mic'
      if (/仿写|写作|改写/.test(label)) return 'write'
      if (/脚本|分镜/.test(label)) return 'script'
      if (/搜索|对标/.test(label)) return 'search'
      if (/问答|咨询/.test(label)) return 'chat'
      return 'spark'
    }

    function WelcomeEditor (props) {
      var w = props.values.welcome || welcomeValues({})
      function change (patch) { props.onChange('welcome', Object.assign({}, w, patch)) }
      function move (i, delta) {
        var rows = w.rows.slice()
        var row = rows.splice(i, 1)[0]
        if (delta) rows.splice(i + delta, 0, row)
        change({ rows: rows })
      }
      function toggle (key, title) {
        return el('label', null, el('input', { type: 'checkbox', checked: w[key],
          onChange: function (e) { change({ [key]: e.target.checked }) } }), title)
      }
      var preview = React.useState(false)
      var values = props.values
      return el('div', { className: 'eh-welcome-edit' },
        el('div', { className: 'eh-wbar' }, '对话欢迎语',
          el('button', { type: 'button', 'aria-expanded': preview[0], onClick: function () { preview[1](!preview[0]) } },
            preview[0] ? '收起预览' : '预览效果', welcomeIcon(preview[0] ? 'up' : 'down', 14))),
        preview[0] && el(WelcomeCard, { preview: true, card: Object.assign({ displayName: values.displayName || '我的专家',
          description: values.description, avatarUrl: props.avatar }, welcomePayload(values)), input: { phase: 'preview' } }),
        el('textarea', { rows: 3, value: w.intro, 'aria-label': '专家欢迎语', placeholder: '向用户介绍你能做什么，留空时显示专家简介',
          onChange: function (e) { change({ intro: e.target.value }) } }),
        el('div', { className: 'eh-woptions' }, toggle('once', '每个会话仅首次展开'), toggle('send', '输入框为空时点击即发送')),
        el('div', { className: 'eh-wbar' }, '快捷指令', el('small', null, w.rows.length + ' / 6')),
        el('div', { className: 'eh-wlist' },
          w.rows.length > 0 && el('div', { className: 'eh-pref eh-whead', 'aria-hidden': true }, el('span'),el('span', null, '按钮名称'),el('span', null, '完整指令'),el('span', null, '操作')),
          w.rows.map(function (row, i) {
            function input (key, label) {
              return el('input', { type: 'text', value: row[key], placeholder: label, 'aria-label': label + (i + 1),
                onChange: function (e) {
                  var rows = w.rows.slice()
                  rows[i] = Object.assign({}, row, { [key]: e.target.value })
                  change({ rows: rows })
                } })
            }
            function button (delta, label, icon, disabled) {
              return el('button', { type: 'button', title: label, 'aria-label': label + (i + 1), disabled: disabled,
                onClick: function () { move(i, delta) } }, welcomeIcon(icon))
            }
            return el('div', { className: 'eh-pref', key: i }, el('small', null, '0' + (i + 1)), input('label', '按钮名称'), input('text', '完整指令'),
              el('div', { className: 'eh-wtools' },button(-1, '上移', 'up', !i), button(1, '下移', 'down', i === w.rows.length - 1), button(0, '删除', 'trash', false)))
          }),
          w.rows.length < 6 && el('button', { type: 'button', className: 'eh-add',
            onClick: function () { change({ rows: w.rows.concat({ label: '', text: '' }) }) } }, welcomeIcon('plus'), '添加快捷指令')))
    }

    // The home stack owns the headline and picker. Keep the slot mounted so
    // the input actions and draft stay bound to the original session.
    function useHomeLauncher (preview) {
      var ref = React.useRef(null)
      var active = React.useState(false)
      React.useLayoutEffect(function () {
        var node = ref.current
        if (!node || preview) return
        var phase = node.closest('[data-phase="hero"],[data-phase="active"],[data-phase="settling"],[data-content-phase]')
        if (!phase) return
        var entry, stack
        function reset () {
          node.removeAttribute('data-home')
          if (entry) entry.classList.remove('eh-home-entry')
          if (stack) stack.classList.remove('eh-home-stack')
          entry = stack = null
        }
        function sync () {
          reset()
          var mode = phase.dataset.contentPhase || phase.dataset.phase
          active[1](mode === 'active')
          if (mode !== 'hero') return
          node.setAttribute('data-home', '')
          var child = node
          while (child.parentElement && child.parentElement !== phase) {
            var parent = child.parentElement
            var style = getComputedStyle(parent)
            if (style.display === 'flex' && style.flexDirection === 'column' &&
                style.getPropertyValue('--dsh-composer-stack-gap') && parent.children.length >= 4 &&
                child.previousElementSibling && child.previousElementSibling.previousElementSibling) {
              stack = parent
              entry = child
              stack.classList.add('eh-home-stack')
              entry.classList.add('eh-home-entry')
              break
            }
            child = parent
          }
        }
        sync()
        var observer = new MutationObserver(sync)
        observer.observe(phase, { attributes: true, attributeFilter: ['data-phase', 'data-content-phase'] })
        return function () { observer.disconnect(); reset() }
      }, [preview])
      return { ref: ref, floating: active[0] }
    }

    function WelcomeCard (props) {
      var w = welcomeValues(props.card)
      var input = props.input
      var actions = props.actions
      var selected = React.useRef(null)
      var pick = selected.current
      var draft = input.draft || ''
      var start = pick ? draft.indexOf(pick.text) : -1
      var chosen = pick && start >= 0 && start === draft.lastIndexOf(pick.text) && w.rows[pick.index] && w.rows[pick.index].text === pick.text ? pick.index : -1
      // Keep one set of shortcuts across home and active conversation layouts.
      var launcher = useHomeLauncher(props.preview)
      React.useLayoutEffect(function () {
        if (chosen < 0) selected.current = null
      }, [chosen, draft])
      var error = React.useState('')
      var expanded = React.useState(function () {
        try { return props.preview || !w.once || !sessionStorage.getItem(props.identity) } catch (_) { return true }
      })
      React.useEffect(function () {
        if (w.once && !props.preview) { try { sessionStorage.setItem(props.identity, '1') } catch (_) {} }
      }, [props.identity, w.once])
      var send = w.send && (props.preview || (input.draft === '' && !input.attachmentIds.length && !input.occurrences.length))
      function choose (row, index) {
        var span = actions.captureInsertion()
        if (span.draftRev !== undefined && span.draftRev !== input.draftRev) return error[1]('草稿已变化，请重新选择')
        // Replace only the shortcut and preserve the user's surrounding text.
        var next = chosen === index ? null : { index: index, text: row.text }
        var before = chosen < 0 ? '' : draft.slice(0, start)
        var after = chosen < 0 ? draft : draft.slice(start + pick.text.length)
        if (chosen >= 0 && pick.separator && after.startsWith('\n')) after = after.slice(1)
        if (next) next.separator = !!after && !after.startsWith('\n')
        selected.current = next
        actions.setDraft(before + (next ? next.text + (next.separator ? '\n' : '') : '') + after)
        error[1]('')
        if (send && next) actions.submit()
      }
      var floating = launcher.floating
      return el('div', { ref: launcher.ref, className: props.preview ? 'eh-welcome' : 'eh-welcome eh-home-launch' + (floating ? ' eh-floating' : '') },
        !floating && el('details', { open: expanded[0], onToggle: function (e) { expanded[1](e.currentTarget.open) } },
        el('summary', null,
          el('span', { className: 'eh-wmark' }, props.card.avatarUrl ? el('img', { src: props.card.avatarUrl, alt: '' }) : welcomeIcon(/视频/.test(nameOf(props.card)) ? 'video' : 'spark', 20)),
          el('strong', null, nameOf(props.card)), el('small', null, w.rows.length ? (send ? '点击直接发送 ↗' : '点击填入指令') : ''), welcomeIcon('down')),
        el('p', null, w.intro || props.card.description || '你好，我是' + nameOf(props.card) + '。请告诉我你的需求。')),
        w.rows.length && (floating || expanded[0]) ? el('div', { className: 'eh-shortcuts', role: 'group', 'aria-label': '专家快捷指令', style: { '--eh-count': w.rows.length } }, w.rows.map(function (row, i) {
          return el('button', { key: i, type: 'button', 'data-send': send ? '' : undefined, title: input.occurrences?.length ? '为保留引用，暂时无法切换指令' : chosen === i ? '再次点击取消' : row.text, 'aria-pressed': chosen === i, disabled: input.phase !== 'plain' || !!input.occurrences?.length,
            onMouseDown: function (e) { e.preventDefault() }, onClick: function () { choose(row, i) } }, welcomeIcon(promptIcon(row.label || row.text)), el('span', null, row.label || row.text))
        })) : null, send && !floating && expanded[0] && !props.preview && w.rows.length > 0 && el('small', { className: 'eh-send-note' }, '点击直接发送'),
        error[0] && el('small', { role: 'alert' }, error[0]))
    }

    function WelcomeDock (props) {
      var state = React.useState(null)
      React.useEffect(function () {
        var revision = 0
        function refresh () {
          var request = ++revision
          fetchState(props.id).then(function (data) {
            if (revision === request) state[1](data)
          }, function () { if (revision === request) state[1](null) })
        }
        var off = props.bus.subscribe(refresh)
        refresh()
        return function () { revision++; off() }
      }, [props.id, props.bus])
      var data = state[0]
      if (!data || !data.session || !data.session.expertId) return null
      var project = data.session.library === 'project'
      var card = (project ? data.project : data.installed).find(function (c) { return c.id === data.session.expertId })
      if (!card || isBroken(card)) return null
      var key = JSON.stringify(['eh-welcome', props.id, project ? data.projectRoot : 'global', card.id])
      return el(WelcomeCard, { key: key, identity: key, card: card, input: props.input, actions: props.actions })
    }

    // ── 会话胶囊（conversation.input.left）────────────────────────────────

    function ExpertCapsule (props) {
      var t = props.t
      var bus = props.bus
      var sessionId = strOf(props.sessionId)

      var dataState = React.useState(null)
      var data = dataState[0]
      var setData = dataState[1]
      var openState = React.useState(false)
      var open = openState[0]
      var setOpen = openState[1]
      var busyState = React.useState('')
      var busy = busyState[0]
      var setBusy = busyState[1]
      var errorState = React.useState('')
      var error = errorState[0]
      var setError = errorState[1]
      var queryState = React.useState('')
      var query = queryState[0]
      var setQuery = queryState[1]
      var rootRef = React.useRef(null)
      var searchRef = React.useRef(null)

      var installed = data !== null && Array.isArray(data.installed) ? data.installed : []
      var project = data !== null && Array.isArray(data.project) ? data.project : []
      var availableCards = []
      for (var gi = 0; gi < installed.length; gi++) availableCards.push(Object.assign({}, installed[gi], { library: 'global' }))
      for (var pi = 0; pi < project.length; pi++) availableCards.push(Object.assign({}, project[pi], { library: 'project' }))
      var session = data !== null && data.session !== null && typeof data.session === 'object' ? data.session : null
      var currentId = session !== null ? strOf(session.expertId) : ''
      var currentLibrary = session !== null && strOf(session.library) === 'project' ? 'project' : 'global'
      var currentCard = null
      for (var ci = 0; ci < availableCards.length; ci++) {
        if (strOf(availableCards[ci].id) === currentId && strOf(availableCards[ci].library) === currentLibrary) {
          currentCard = availableCards[ci]
          break
        }
      }
      var faceName = currentCard !== null ? nameOf(currentCard) : (session !== null ? strOf(session.displayName) : '')
      var capsuleLabel = faceName !== '' ? faceName : t('capsule.label')
      var faceCard = currentCard !== null ? currentCard : (faceName !== '' ? { displayName: faceName } : null)
      var disabled = sessionId === ''

      function pull () {
        if (sessionId === '') return Promise.resolve(null)
        return fetchState(sessionId).then(function (payload) {
          setData(payload)
          setError('')
          return payload
        }, function (err) {
          setError(t('capsule.loadFailed', { message: errorOf(err) }))
          return null
        })
      }

      React.useEffect(function () { pull() }, [sessionId])

      React.useEffect(function () {
        if (bus === null || bus === undefined || typeof bus.subscribe !== 'function') return undefined
        return bus.subscribe(function () { pull() })
      }, [bus, sessionId])

      // 打开时：外部点击 / Escape 关闭。
      React.useEffect(function () {
        if (!open || typeof document === 'undefined' || document === null) return undefined
        var onPointerDown = function (event) {
          var root = rootRef.current
          if (root === null || root === undefined) return
          if (event.target !== null && event.target !== undefined &&
            typeof root.contains === 'function' && root.contains(event.target)) return
          setOpen(false)
        }
        var onKeyDown = function (event) {
          if (event !== null && event !== undefined && event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return function () {
          document.removeEventListener('pointerdown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])

      // 打开时聚焦搜索框，键盘用户可直接输入。
      React.useEffect(function () {
        var input = searchRef.current
        if (open && input !== null && input !== undefined && typeof input.focus === 'function') input.focus()
      }, [open])

      function toggleOpen () {
        if (disabled) return
        var next = !open
        setOpen(next)
        if (next) {
          setError('')
          pull()
        }
      }

      function switchTo (expertId, library) {
        if (disabled || busy !== '') return
        setError('')
        setBusy('switch')
        postJson(API_BASE + '/switch', {
          sessionId: sessionId,
          expertId: expertId,
          library: library === 'project' ? 'project' : 'global'
        }).then(function () {
          setOpen(false)
          bus.emit({ sessionId: sessionId })
        }, function (err) {
          setError(t('capsule.switchFailed', { message: errorOf(err) }))
          return pull()
        }).then(function () { setBusy('') })
      }

      function pick (card) {
        if (isBroken(card)) return
        switchTo(strOf(card.id), strOf(card.library))
      }

      function clearExpert () {
        switchTo(null, 'global')
      }

      var filtered = filterCards(availableCards, query, 'all', 'order')

      function capsuleItem (card) {
        var id = strOf(card.id)
        var library = strOf(card.library) === 'project' ? 'project' : 'global'
        var current = id !== '' && id === currentId && library === currentLibrary
        var broken = isBroken(card)
        var title = broken ? strOf(card.broken) : (professionOf(card) !== '' ? professionOf(card) : strOf(card.description))
        return el('button', {
          key: library + ':' + id,
          type: 'button',
          role: 'option',
          className: 'eh-pop-item',
          'data-current': current ? 'true' : undefined,
          'data-library': library,
          'aria-selected': current ? 'true' : 'false',
          disabled: busy !== '' || broken,
          title: title,
          onClick: function () { pick(card) }
        },
          el(AvatarFace, { card: card, className: 'eh-pop-avatar', glyphClassName: 'eh-pop-avatar' }),
          el('span', { className: 'eh-pop-main' },
            el('span', { className: 'eh-pop-name' }, nameOf(card)),
            professionOf(card) !== '' && professionOf(card) !== nameOf(card)
              ? el('span', { className: 'eh-pop-prof' }, professionOf(card))
              : null,
            broken ? el('span', { className: 'eh-pop-prof' }, el(Icon, { name: 'warning', size: 12 }), ' ' + strOf(card.broken)) : null),
          current ? el('span', { className: 'eh-pop-check', title: t('capsule.current') }, el(Icon, { name: 'check', size: 14 })) : null)
      }

      function groupView (title, cards) {
        if (cards.length === 0) return null
        var items = []
        for (var i = 0; i < cards.length; i++) items.push(capsuleItem(cards[i]))
        return el('div', { className: 'eh-pop-group' },
          el('div', { className: 'eh-pop-group-title' }, title, el('span', { className: 'eh-pop-group-count' }, String(cards.length))),
          el('div', { className: 'eh-pop-grid', role: 'listbox', 'aria-label': title }, items))
      }

      var globalFiltered = []
      var projectFiltered = []
      for (var fi = 0; fi < filtered.length; fi++) {
        if (strOf(filtered[fi].library) === 'project') projectFiltered.push(filtered[fi])
        else globalFiltered.push(filtered[fi])
      }

      var listView = null
      if (data === null) {
        listView = el('div', { className: 'eh-pop-empty' }, t('capsule.loading'))
      } else if (filtered.length === 0) {
        if (availableCards.length === 0) {
          listView = el('div', { className: 'eh-pop-empty' },
            t('capsule.empty'),
            el('span', { className: 'eh-pop-empty-tip' }, t('capsule.emptyHint')))
        } else {
          listView = el('div', { className: 'eh-pop-empty' }, t('capsule.noMatch'))
        }
      } else {
        listView = el('div', { className: 'eh-pop-groups' },
          groupView(t('capsule.global'), globalFiltered),
          groupView(t('capsule.project'), projectFiltered))
      }

      var popover = null
      if (open) {
        popover = el('div', {
          className: 'eh-pop',
          role: 'dialog',
          'aria-label': t('capsule.title')
        },
          el('div', { className: 'eh-pop-head' },
            el('input', {
              ref: searchRef,
              className: 'eh-pop-search',
              type: 'search',
              value: query,
              placeholder: t('capsule.search'),
              'aria-label': t('capsule.search'),
              onChange: function (event) { setQuery(event.target.value) }
            })),
          error !== '' ? el('div', { className: 'eh-pop-error', role: 'alert' }, error) : null,
          listView,
          currentId !== '' ? el('div', { className: 'eh-pop-sep', 'aria-hidden': 'true' }) : null,
          currentId !== '' ? el('button', {
            className: 'eh-pop-none', type: 'button',
            disabled: busy !== '',
            title: t('capsule.none'),
            onClick: clearExpert
          }, el(Icon, { name: 'close', size: 12 }), ' ', t('capsule.none')) : null,
          el('div', { className: 'eh-pop-foot' },
            el('div', null, t('capsule.openCenter')),
            el('div', { className: 'eh-pop-foot-hint' }, t('capsule.aiEditHint'))))
      }

      return el('div', { className: 'eh-cap-wrap', ref: rootRef },
        el('button', {
          className: 'eh-cap',
          type: 'button',
          title: disabled ? t('capsule.noSession') : t('capsule.title'),
          'aria-label': disabled ? t('capsule.noSession') : t('capsule.title'),
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          'aria-busy': busy !== '' ? 'true' : undefined,
          'data-open': open ? 'true' : undefined,
          disabled: disabled || busy !== '',
          onClick: toggleOpen
        },
          busy !== '' ? el('span', { className: 'eh-spin', 'aria-hidden': 'true' }) : null,
          busy === '' ? el(AvatarFace, { card: faceCard, className: 'eh-cap-avatar', glyphClassName: 'eh-cap-avatar' }) : null,
          el('span', { className: 'eh-cap-label' }, capsuleLabel),
          el('span', {
            className: 'eh-cap-caret',
            'data-open': open ? 'true' : undefined,
            'aria-hidden': 'true'
          }, el(Icon, { name: 'chevronDown', size: 12 }))),
        popover)
    }

    // ── 专家卡片 ───────────────────────────────────────────────────────────

    function ExpertCardView (props) {
      var t = props.t
      var card = props.card
      var mode = props.mode
      var laneBusy = props.laneBusy === true
      var broken = isBroken(card)
      var updatable = card.updatable === true
      var installed = card.installed === true
      var name = nameOf(card)
      var profession = professionOf(card)
      var desc = strOf(card.description) || strOf(card.roleExcerpt)
      var skills = skillsOf(card)
      var roleChars = typeof card.roleChars === 'number' && isFinite(card.roleChars) ? card.roleChars : 0
      var sourceLabel = strOf(card.sourceLabel)

      var actions = []
      actions.push(el('button', {
        key: 'detail', className: 'eh-btn eh-btn-sm', type: 'button',
        disabled: laneBusy,
        onClick: function () { props.onAction(card, 'detail') }
      }, t('page.detail')))

      if (mode === 'installed') {
        if (updatable) {
          actions.push(el('button', {
            key: 'update', className: 'eh-btn eh-btn-sm', type: 'button',
            'data-variant': 'primary',
            disabled: laneBusy || broken,
            onClick: function () { props.onAction(card, 'update') }
          }, t('page.update')))
        }
        if (props.confirmDelete === true) {
          actions.push(el('button', {
            key: 'confirm-delete', className: 'eh-btn eh-btn-sm', type: 'button',
            'data-variant': 'danger',
            disabled: laneBusy,
            onClick: function () { props.onAction(card, 'confirm-delete') }
          }, t('installed.confirmDelete')))
          actions.push(el('button', {
            key: 'cancel-delete', className: 'eh-btn eh-btn-sm', type: 'button',
            disabled: laneBusy,
            onClick: function () { props.onAction(card, 'cancel-delete') }
          }, t('page.cancel')))
        } else {
          actions.push(el('button', {
            key: 'export', className: 'eh-btn eh-btn-sm', type: 'button',
            disabled: laneBusy || broken,
            title: t('pack.cardHint'),
            onClick: function () { props.onAction(card, 'export') }
          }, t('page.export')))
          actions.push(el('button', {
            key: 'delete', className: 'eh-btn eh-btn-sm', type: 'button',
            'data-variant': 'danger',
            disabled: laneBusy,
            title: t('installed.deleteHint'),
            onClick: function () { props.onAction(card, 'delete') }
          }, t('page.delete')))
        }
      } else {
        if (!installed) {
          actions.push(el('button', {
            key: 'import', className: 'eh-btn eh-btn-sm', type: 'button',
            'data-variant': 'primary',
            disabled: laneBusy || broken,
            onClick: function () { props.onAction(card, 'import') }
          }, t('page.import')))
        } else if (updatable) {
          actions.push(el('button', {
            key: 'update', className: 'eh-btn eh-btn-sm', type: 'button',
            'data-variant': 'primary',
            disabled: laneBusy || broken,
            onClick: function () { props.onAction(card, 'update') }
          }, t('page.update')))
        } else {
          actions.push(el('span', { key: 'installed', className: 'eh-badge', 'data-kind': 'ok' },
            el(Icon, { name: 'check', size: 12 }), ' ', t('tab.installed')))
        }
      }

      var marks = []
      if (updatable) marks.push(el('span', { key: 'up', className: 'eh-badge', 'data-kind': 'update' },
        el(Icon, { name: 'up', size: 12 }), ' ', t('installed.updatable')))
      if (broken) marks.push(el('span', { key: 'bad', className: 'eh-badge', 'data-kind': 'warn' },
        el(Icon, { name: 'warning', size: 12 }), ' ', t('installed.broken')))
      if (mode === 'installed') {
        var isProject = strOf(card.library) === 'project'
        marks.push(el('span', {
          key: 'library',
          className: 'eh-badge',
          'data-kind': isProject ? 'project' : 'muted'
        }, t(isProject ? 'library.project' : 'library.global')))
      }

      var skillPips = []
      for (var spi = 0; spi < skills.length; spi++) {
        var skill = skills[spi] !== null && typeof skills[spi] === 'object' ? skills[spi] : {}
        var skillName = strOf(skill.name)
        if (skillName === '') continue
        var skillDesc = strOf(skill.description)
        var skillTitle = skillDesc !== ''
          ? skillName + ' — ' + skillDesc.slice(0, 160) + (skillDesc.length > 160 ? '…' : '')
          : skillName
        skillPips.push(el('span', {
          className: 'eh-skill-pip',
          key: 'skill:' + spi,
          title: skillTitle,
          role: 'img',
          'aria-label': skillName
        }, firstGlyph(skillName)))
      }

      var descText = desc !== '' ? desc : (broken ? strOf(card.broken) : t('detail.noDescription'))

      return el('li', {
        className: 'eh-card',
        'data-broken': broken ? 'true' : undefined,
        'data-updatable': updatable ? 'true' : undefined
      },
        el('div', { className: 'eh-card-head' },
          el(AvatarFace, { card: card, className: 'eh-avatar', glyphClassName: 'eh-avatar' }),
          el('div', { className: 'eh-card-titles' },
            el('div', { className: 'eh-card-name-row' },
              el('span', { className: 'eh-card-name', title: name }, name),
              marks),
            el('span', { className: 'eh-card-sub', title: subOf(card) }, subOf(card)))),
        el('p', { className: 'eh-card-desc', title: descText }, descText),
        el('div', {
          className: 'eh-card-skills',
          title: skillPips.length > 0 ? t('installed.skills', { n: skills.length }) : t('installed.noSkills')
        },
          skillPips.length > 0
            ? skillPips
            : el('span', { className: 'eh-card-skills-empty' }, t('installed.noSkills'))),
        el('div', { className: 'eh-card-meta' },
          el('span', { className: 'eh-meta' }, t('installed.roleChars', { n: roleChars })),
          sourceLabel !== '' ? el('span', { className: 'eh-meta', title: sourceLabel }, sourceLabel) : null),
        el('div', { className: 'eh-actions' }, actions))
    }

    // ── 详情抽屉 ───────────────────────────────────────────────────────────

    function DetailDrawer (props) {
      var t = props.t
      var card = props.card !== null && props.card !== undefined ? props.card : {}
      var scope = props.scope === 'workbuddy' ? 'workbuddy' : 'installed'
      var sessionId = strOf(props.sessionId)
      var laneBusy = props.laneBusy === true

      var detailState = React.useState(null)
      var detail = detailState[0]
      var setDetail = detailState[1]
      var loadingState = React.useState(true)
      var loading = loadingState[0]
      var setLoading = loadingState[1]
      var errorState = React.useState('')
      var error = errorState[0]
      var setError = errorState[1]
      var skillState = React.useState('')
      var openSkill = skillState[0]
      var setOpenSkill = skillState[1]

      var cardId = strOf(card.id)

      function load () {
        setLoading(true)
        setError('')
        api(detailUrl(cardId, scope)).then(function (payload) {
          setDetail(payload)
          setLoading(false)
          return payload
        }, function (err) {
          setError(errorOf(err))
          setLoading(false)
          return null
        })
      }

      React.useEffect(function () { load() }, [cardId, scope])

      var current = detail !== null && detail.card !== null && typeof detail.card === 'object' ? detail.card : card
      var roleText = detail !== null && typeof detail.roleText === 'string' ? detail.roleText : ''
      var skills = detail !== null && Array.isArray(detail.skills) ? detail.skills : skillsOf(card)
      var quickPrompts = listOfStrings(current.quickPrompts)
      var tags = listOfStrings(current.tags)
      var description = strOf(current.description) || strOf(current.roleExcerpt)
      var sourceLabel = strOf(current.sourceLabel)
      var categoryLabel = strOf(current.categoryLabel)
      var roleChars = roleText !== '' ? roleText.length : (typeof current.roleChars === 'number' ? current.roleChars : 0)
      // installed 列表里 scope 本身已表明「已安装」，字段缺失时按已安装处理。
      var installedFlag = scope === 'installed' ? current.installed !== false : current.installed === true

      var body = []
      if (loading && detail === null) {
        body.push(el('p', { className: 'eh-hint' }, t('detail.loading')))
      } else if (error !== '' && detail === null) {
        body.push(el('div', { className: 'eh-notice', 'data-kind': 'error', role: 'alert' },
          t('detail.loadFailed') + '：' + error + ' ',
          el('button', {
            className: 'eh-btn eh-btn-sm', type: 'button',
            onClick: load
          }, t('page.retry'))))
      } else {
        body.push(el('div', { className: 'eh-detail-top' },
          el(AvatarFace, { card: current, className: 'eh-detail-face', glyphClassName: 'eh-detail-face' }),
          el('div', { className: 'eh-detail-titles' },
            el('div', { className: 'eh-card-name-row' },
              el('span', { className: 'eh-detail-name' }, nameOf(current)),
              current.updatable === true
                ? el('span', { className: 'eh-badge', 'data-kind': 'update' }, el(Icon, { name: 'up', size: 12 }), ' ', t('installed.updatable'))
                : null,
              current.broken !== undefined && strOf(current.broken) !== ''
                ? el('span', { className: 'eh-badge', 'data-kind': 'warn' }, el(Icon, { name: 'warning', size: 12 }), ' ', t('installed.broken'))
                : null),
            professionOf(current) !== '' ? el('span', { className: 'eh-detail-prof' }, professionOf(current)) : null,
            el('span', { className: 'eh-detail-id' }, strOf(current.id)))))

        body.push(el('div', { className: 'eh-detail-meta' },
          sourceLabel !== '' ? el('span', { className: 'eh-badge' }, t('detail.meta', { label: sourceLabel })) : null,
          categoryLabel !== '' ? el('span', { className: 'eh-badge' }, t('detail.category', { label: categoryLabel })) : null,
          skills.length > 0
            ? el('span', { className: 'eh-badge' }, t('installed.skills', { n: skills.length }))
            : null))

        body.push(el('p', { className: 'eh-detail-desc' }, description !== '' ? description : t('detail.noDescription')))

        if (tags.length > 0) {
          var tagNodes = []
          for (var ti = 0; ti < tags.length; ti++) {
            tagNodes.push(el('span', { className: 'eh-tag', key: 'tag:' + ti }, tags[ti]))
          }
          body.push(el('div', { className: 'eh-tags' }, tagNodes))
        }

        if (quickPrompts.length > 0) {
          var quickNodes = []
          for (var qi = 0; qi < quickPrompts.length; qi++) {
            quickNodes.push(el('span', { className: 'eh-quick-item', key: 'q:' + qi }, quickPrompts[qi]))
          }
          body.push(el('div', { className: 'eh-section' },
            el('div', { className: 'eh-section-head' },
              el('span', null, t('detail.quickPrompts')),
              el('span', { className: 'eh-section-count' }, String(quickPrompts.length))),
            el('div', { className: 'eh-section-pad' },
              el('div', { className: 'eh-quick' }, quickNodes))))
        }

        var skillItems = []
        for (var si = 0; si < skills.length; si++) {
          skillItems.push(skillRow(skills[si], si))
        }
        body.push(el('div', { className: 'eh-section' },
          el('div', { className: 'eh-section-head' },
            el('span', null, t('detail.skills') + '（' + skills.length + '）'),
            el('span', { className: 'eh-section-count' },
              skills.length > 0 ? t('installed.skills', { n: skills.length }) : '')),
          skills.length === 0
            ? el('div', { className: 'eh-section-pad' },
                el('p', { className: 'eh-hint' }, t('detail.noSkills')))
            : el('div', null, skillItems)))

        body.push(el('div', { className: 'eh-section' },
          el('div', { className: 'eh-section-head' },
            el('span', null, t('detail.role')),
            el('span', { className: 'eh-section-count' }, t('detail.roleChars', { n: roleChars }))),
          roleText !== ''
            ? el('pre', { className: 'eh-role-text' }, roleText)
            : el('div', { className: 'eh-section-pad' },
                el('p', { className: 'eh-hint' }, t('detail.noRole')))))

        if (installedFlag && sessionId === '') {
          body.push(el('p', { className: 'eh-hint' }, t('detail.noSession')))
        }
        if (scope === 'workbuddy' && !installedFlag) {
          body.push(el('p', { className: 'eh-hint' }, t('detail.notInstalled')))
        }
      }

      function skillRow (skill, index) {
        var name = strOf(skill.name) || 'skill-' + (index + 1)
        var open = openSkill === name
        var content = typeof skill.content === 'string' ? skill.content : ''
        var chars = typeof skill.chars === 'number' ? skill.chars : content.length
        return el('div', { className: 'eh-skill', key: name },
          el('button', {
            className: 'eh-skill-head', type: 'button',
            'aria-expanded': open ? 'true' : 'false',
            onClick: function () { setOpenSkill(open ? '' : name) }
          },
            el('span', { className: 'eh-skill-name', title: name }, name),
            el('span', { className: 'eh-skill-meta' },
              strOf(skill.description) !== '' ? strOf(skill.description) : '',
              el('span', null, t('detail.skillChars', { n: chars })),
              el('span', { 'aria-hidden': 'true' }, el(Icon, { name: open ? 'chevronDown' : 'chevronRight', size: 12 })))),
          open
            ? el('pre', { className: 'eh-skill-body' }, content !== '' ? content : t('detail.loading'))
            : null)
      }

      var footer = []
      footer.push(el('button', {
        key: 'close', className: 'eh-btn', type: 'button',
        onClick: props.onClose
      }, t('page.close')))
      if (scope === 'installed') {
        footer.push(el('button', {
          key: 'edit', className: 'eh-btn', type: 'button',
          disabled: laneBusy,
          onClick: function () { props.onEdit(current) }
        }, t('page.edit')))
      } else if (!installedFlag) {
        footer.push(el('button', {
          key: 'import', className: 'eh-btn', type: 'button',
          'data-variant': 'primary',
          disabled: laneBusy || isBroken(current),
          onClick: function () { props.onImport(current) }
        }, t('page.import')))
      }
      if (installedFlag) {
        footer.push(el('button', {
          key: 'use', className: 'eh-btn', type: 'button',
          'data-variant': 'primary',
          disabled: laneBusy || sessionId === '',
          title: sessionId === '' ? t('detail.noSession') : undefined,
          onClick: function () { props.onUse(current) }
        }, t('detail.use')))
      }

      return el(Overlay, {
        t: t,
        kind: 'drawer',
        title: t('detail.title'),
        onClose: props.onClose,
        footer: footer
      }, body)
    }

    // ── 编辑对话框 ─────────────────────────────────────────────────────────

    function EditDialog (props) {
      var t = props.t
      var card = props.card !== null && props.card !== undefined ? props.card : {}
      var cardId = strOf(card.id)

      var phaseState = React.useState('loading')
      var phase = phaseState[0]
      var setPhase = phaseState[1]
      var errorState = React.useState('')
      var error = errorState[0]
      var setError = errorState[1]
      var valuesState = React.useState(null)
      var values = valuesState[0]
      var setValues = valuesState[1]
      var avatarState = React.useState('')
      var avatarDataUrl = avatarState[0]
      var setAvatarDataUrl = avatarState[1]
      var avatarErrorState = React.useState('')
      var avatarError = avatarErrorState[0]
      var setAvatarError = avatarErrorState[1]
      var formErrorState = React.useState('')
      var formError = formErrorState[0]
      var setFormError = formErrorState[1]
      var savingState = React.useState(false)
      var saving = savingState[0]
      var setSaving = savingState[1]
      var skillsState = React.useState([])
      var skills = skillsState[0]
      var setSkills = skillsState[1]
      var skillPathState = React.useState('')
      var skillPath = skillPathState[0]
      var setSkillPath = skillPathState[1]
      var skillBusyState = React.useState(false)
      var skillBusy = skillBusyState[0]
      var setSkillBusy = skillBusyState[1]
      var skillNoticeState = React.useState('')
      var skillNotice = skillNoticeState[0]
      var setSkillNotice = skillNoticeState[1]

      function load () {
        setPhase('loading')
        setError('')
        api(detailUrl(cardId, 'installed')).then(function (payload) {
          var actual = payload !== null && payload.card !== null && typeof payload.card === 'object'
            ? payload.card
            : card
          setValues({
            displayName: nameOf(actual),
            id: strOf(actual.id),
            profession: strOf(actual.profession),
            description: strOf(actual.description),
            tags: listOfStrings(actual.tags).join(', '),
            quickPrompts: listOfStrings(actual.quickPrompts).join('\n'),
            roleText: payload !== null && typeof payload.roleText === 'string' ? payload.roleText : ''
          })
          var loadedSkills = []
          var rawSkills = payload !== null && Array.isArray(payload.skills) ? payload.skills : []
          for (var i = 0; i < rawSkills.length; i++) {
            loadedSkills.push({
              name: strOf(rawSkills[i] && rawSkills[i].name),
              content: rawSkills[i] !== null && typeof rawSkills[i].content === 'string' ? rawSkills[i].content : ''
            })
          }
          setSkills(loadedSkills)
          setPhase('ready')
          return payload
        }, function (err) {
          setError(errorOf(err))
          setPhase('error')
          return null
        })
      }

      React.useEffect(function () { load() }, [cardId])

      function onChange (field, value) {
        setValues(function (previous) {
          if (previous === null) return previous
          var next = Object.assign({}, previous)
          next[field] = value
          return next
        })
        if (formError !== '') setFormError('')
      }

      function onAvatarFile (event) {
        var input = event !== null && event !== undefined ? event.target : null
        var file = input !== null && input !== undefined && input.files ? input.files[0] : null
        readAvatarFile(file, t, function (dataUrl, message) {
          if (message !== '') {
            setAvatarError(message)
          } else {
            setAvatarError('')
            setAvatarDataUrl(dataUrl)
          }
          if (input !== null && input !== undefined) input.value = ''
        })
      }

      function changeSkill (index, field, value) {
        setSkills(function (previous) {
          var next = previous.slice()
          var row = Object.assign({}, next[index])
          row[field] = value
          next[index] = row
          return next
        })
        if (formError !== '') setFormError('')
      }

      function addSkillRow () {
        setSkills(function (previous) { return previous.concat([{ name: '', content: '' }]) })
      }

      function removeSkillRow (index) {
        setSkills(function (previous) {
          return previous.filter(function (_row, at) { return at !== index })
        })
      }

      function importSkill () {
        if (skillBusy || saving) return
        var rawPath = strOf(skillPath)
        setSkillNotice('')
        if (rawPath === '') {
          setSkillNotice(t('edit.skillImportFailed', { message: t('import.emptyPath') }))
          return
        }
        setSkillBusy(true)
        postJson(API_BASE + '/skill-import', { id: cardId, path: rawPath }).then(function () {
          setSkillNotice(t('edit.skillImported'))
          setSkillPath('')
          return load()
        }, function (err) {
          setSkillNotice(t('edit.skillImportFailed', { message: errorOf(err) }))
          return null
        }).then(function () {
          setSkillBusy(false)
        })
      }

      function submit () {
        if (saving || values === null) return
        setFormError('')
        var displayName = strOf(values.displayName)
        var description = strOf(values.description)
        if (displayName === '') {
          setFormError(t('create.requiredName'))
          return
        }
        if (description === '') {
          setFormError(t('create.requiredDescription'))
          return
        }
        var payload = {
          displayName: displayName,
          profession: strOf(values.profession),
          description: description,
          tags: parseTags(values.tags),
          quickPrompts: parseLines(values.quickPrompts, 6)
        }
        var skillRows = []
        for (var si = 0; si < skills.length; si++) {
          var row = skills[si] !== null && typeof skills[si] === 'object' ? skills[si] : {}
          var skillName = strOf(row.name)
          var skillContent = typeof row.content === 'string' ? row.content : ''
          if (skillName === '' && strOf(skillContent) === '') continue
          if (skillName === '' || strOf(skillContent) === '') {
            setFormError(t('edit.skillInvalid'))
            return
          }
          skillRows.push({ name: skillName, content: skillContent })
        }
        payload.skills = skillRows
        var roleText = values.roleText
        if (strOf(roleText) !== '') payload.roleText = roleText
        if (avatarDataUrl !== '') payload.avatarDataUrl = avatarDataUrl
        setSaving(true)
        props.onSave(card, payload).then(function () {
          setSaving(false)
        }, function () {
          setSaving(false)
        })
      }

      if (phase === 'loading') {
        return el(Overlay, { t: t, title: t('edit.title'), onClose: props.onClose },
          el('p', { className: 'eh-hint' }, t('detail.loading')))
      }
      if (phase === 'error') {
        return el(Overlay, { t: t, title: t('edit.title'), onClose: props.onClose },
          el('div', { className: 'eh-notice', 'data-kind': 'error', role: 'alert' },
            t('edit.loadFailed') + '：' + error + ' ',
            el('button', { className: 'eh-btn eh-btn-sm', type: 'button', onClick: load }, t('page.retry'))))
      }

      var previewUrl = avatarDataUrl !== '' ? avatarDataUrl : strOf(card.avatarUrl)
      var skillsView = el(SkillsEditor, {
        t: t,
        skills: skills,
        skillPath: skillPath,
        skillBusy: skillBusy,
        skillNotice: skillNotice,
        onChangeSkill: changeSkill,
        onAddSkill: addSkillRow,
        onRemoveSkill: removeSkillRow,
        onPathChange: setSkillPath,
        onImport: importSkill
      })
      return el(Overlay, {
        t: t,
        title: t('edit.title'),
        onClose: props.onClose,
        footer: [
          el('button', {
            key: 'cancel', className: 'eh-btn', type: 'button',
            disabled: saving,
            onClick: props.onClose
          }, t('page.cancel')),
          el('button', {
            key: 'save', className: 'eh-btn', type: 'button',
            'data-variant': 'primary',
            disabled: saving || props.laneBusy === true,
            onClick: submit
          }, saving ? t('edit.saving') : t('edit.save'))
        ]
      },
        el('p', { className: 'eh-hint' }, t('edit.subtitle')),
        el(ExpertFormFields, {
          t: t,
          idPrefix: 'eh-edit',
          values: values,
          showId: false,
          onChange: onChange,
          avatarUrl: previewUrl,
          avatarError: avatarError,
          roleHint: t('edit.roleHint'),
          avatarHint: t('edit.avatarKeep'),
          onAvatarFile: onAvatarFile
        }),
        formError !== '' ? el('p', { className: 'eh-form-error', role: 'alert' }, formError) : null,
        skillsView)
    }

    // ── 新建表单 ───────────────────────────────────────────────────────────

    function emptyFormValues () {
      return {
        displayName: '',
        id: '',
        profession: '',
        description: '',
        tags: '',
        quickPrompts: '',
        roleText: ''
      }
    }

    /**
     * 技能编辑器：新建与编辑共用。editing 时按钮直接导入；新建时把路径加入
     * 待导入列表，由 host 在创建专家后导入。
     */
    function LegacySkillsEditor (props) {
      var t = props.t
      var skills = arrOf(props.skills)
      var paths = arrOf(props.paths)
      var skillPath = strOf(props.skillPath)
      var skillNotice = strOf(props.skillNotice)
      var readOnly = props.readOnly === true

      var nodes = []
      for (var i = 0; i < skills.length; i++) {
        var row = skills[i] !== null && typeof skills[i] === 'object' ? skills[i] : {}
        nodes.push(el('div', { className: 'eh-skill-row', key: 'skill:' + i },
          el('div', { className: 'eh-form-row' },
            el('input', {
              className: 'eh-input',
              type: 'text',
              readOnly: readOnly,
              value: row.name !== undefined ? row.name : '',
              placeholder: t('edit.skillNamePlaceholder'),
              onChange: (function (at) {
                return function (event) { if (!readOnly) props.onChangeSkill(at, 'name', event.target.value) }
              })(i)
            }),
            readOnly ? null : el('button', {
              className: 'eh-btn eh-btn-sm', type: 'button', 'data-variant': 'danger',
              onClick: (function (at) {
                return function () { props.onRemoveSkill(at) }
              })(i)
            }, t('page.delete'))),
          el('textarea', {
            className: 'eh-textarea',
            rows: 4,
            readOnly: readOnly,
            value: row.content !== undefined ? row.content : '',
            placeholder: t('edit.skillContentPlaceholder'),
            onChange: (function (at) {
              return function (event) { if (!readOnly) props.onChangeSkill(at, 'content', event.target.value) }
            })(i)
          })))
      }

      var pathNodes = []
      for (var p = 0; p < paths.length; p++) {
        pathNodes.push(el('li', { className: 'eh-trash-item', key: 'path:' + p },
          el('code', { className: 'eh-source-path' }, strOf(paths[p])),
          el('button', {
            className: 'eh-btn eh-btn-sm', type: 'button', 'data-variant': 'danger',
            onClick: (function (at) {
              return function () { props.onRemovePath(at) }
            })(p)
          }, t('page.delete'))))
      }

      return el('div', { className: 'eh-panel-card' },
        el('h3', { className: 'eh-card-title' }, t('edit.skillsTitle')),
        el('p', { className: 'eh-hint' }, t(props.paths !== undefined ? 'create.skillsHint' : 'edit.skillsHint')),
        skills.length === 0 ? el('p', { className: 'eh-hint' }, t('edit.skillsEmpty')) : null,
        nodes.length > 0 ? el('div', { className: 'eh-skill-list' }, nodes) : null,
        readOnly ? null : el('div', { className: 'eh-form-actions' },
          el('button', { className: 'eh-btn eh-btn-sm', type: 'button', onClick: props.onAddSkill }, t('edit.addSkill'))),
        readOnly ? null : el('div', { className: 'eh-field' },
          el('label', { className: 'eh-label' }, t('edit.skillImport')),
          el('input', {
            className: 'eh-input',
            type: 'text',
            value: skillPath,
            placeholder: t('edit.skillPathPlaceholder'),
            onChange: function (event) { props.onPathChange(event.target.value) }
          })),
        readOnly ? null : el('div', { className: 'eh-form-actions' },
          el('button', {
            className: 'eh-btn', type: 'button',
            disabled: props.skillBusy === true,
            onClick: props.paths !== undefined ? props.onAddPath : props.onImport
          },
            props.skillBusy === true ? el('span', { className: 'eh-spin', 'aria-hidden': 'true' }) : null,
            props.skillBusy === true ? t('edit.skillImporting') : t(props.paths !== undefined ? 'create.addSkillPath' : 'edit.skillImport'))),
        readOnly ? null : (pathNodes.length > 0
          ? el('div', { className: 'eh-field' },
              el('span', { className: 'eh-label' }, t('create.pendingSkillPaths')),
              el('ul', { className: 'eh-trash-list' }, pathNodes))
          : null),
        skillNotice !== '' ? el('p', { className: 'eh-hint' }, skillNotice) : null)
    }

    /**
     * 统一的专家档案：详情与编辑合并成一个页面。
     * - installed：字段可直接编辑，底部「保存修改」；
     * - WorkBuddy 市场：只读预览，底部直接「导入到专家库」。
     */
    function LegacyExpertStudioDialog (props) {
      var t = props.t
      var card = props.card !== null && props.card !== undefined ? props.card : {}
      var scope = props.scope === 'workbuddy' ? 'workbuddy' : 'installed'
      var cardId = strOf(card.id)

      var phaseState = React.useState('loading')
      var phase = phaseState[0]
      var setPhase = phaseState[1]
      var errorState = React.useState('')
      var error = errorState[0]
      var setError = errorState[1]
      var detailState = React.useState(card)
      var detailCard = detailState[0]
      var setDetailCard = detailState[1]
      var valuesState = React.useState(null)
      var values = valuesState[0]
      var setValues = valuesState[1]
      var skillsState = React.useState([])
      var skills = skillsState[0]
      var setSkills = skillsState[1]
      var skillPathState = React.useState('')
      var skillPath = skillPathState[0]
      var setSkillPath = skillPathState[1]
      var skillBusyState = React.useState(false)
      var skillBusy = skillBusyState[0]
      var setSkillBusy = skillBusyState[1]
      var skillNoticeState = React.useState('')
      var skillNotice = skillNoticeState[0]
      var setSkillNotice = skillNoticeState[1]
      var avatarState = React.useState('')
      var avatarDataUrl = avatarState[0]
      var setAvatarDataUrl = avatarState[1]
      var avatarErrorState = React.useState('')
      var avatarError = avatarErrorState[0]
      var setAvatarError = avatarErrorState[1]
      var formErrorState = React.useState('')
      var formError = formErrorState[0]
      var setFormError = formErrorState[1]
      var savingState = React.useState(false)
      var saving = savingState[0]
      var setSaving = savingState[1]
      var noticeState = React.useState('')
      var notice = noticeState[0]
      var setNotice = noticeState[1]

      function load () {
        if (cardId === '') {
          setError('缺少专家 id')
          setPhase('error')
          return Promise.resolve(null)
        }
        setPhase('loading')
        setError('')
        return api(detailUrl(cardId, scope)).then(function (payload) {
          var actual = payload !== null && payload.card !== null && typeof payload.card === 'object' ? payload.card : card
          setDetailCard(actual)
          setValues({
            displayName: nameOf(actual),
            id: strOf(actual.id),
            profession: strOf(actual.profession),
            description: strOf(actual.description),
            tags: listOfStrings(actual.tags).join(', '),
            quickPrompts: listOfStrings(actual.quickPrompts).join('\n'),
            roleText: payload !== null && typeof payload.roleText === 'string' ? payload.roleText : ''
          })
          var rows = []
          var raw = payload !== null && Array.isArray(payload.skills) ? payload.skills : []
          for (var i = 0; i < raw.length; i++) {
            rows.push({
              name: strOf(raw[i] && raw[i].name),
              content: raw[i] !== null && typeof raw[i].content === 'string' ? raw[i].content : ''
            })
          }
          setSkills(rows)
          setPhase('ready')
          return payload
        }, function (err) {
          setError(errorOf(err))
          setPhase('error')
          return null
        })
      }

      React.useEffect(function () { load() }, [cardId, scope])

      function onChange (field, value) {
        setValues(function (previous) {
          if (previous === null) return previous
          var next = Object.assign({}, previous)
          next[field] = value
          return next
        })
        if (formError !== '') setFormError('')
      }

      function onAvatarFile (event) {
        var input = event !== null && event !== undefined ? event.target : null
        var file = input !== null && input !== undefined && input.files ? input.files[0] : null
        readAvatarFile(file, t, function (dataUrl, message) {
          if (message !== '') setAvatarError(message)
          else {
            setAvatarError('')
            setAvatarDataUrl(dataUrl)
          }
          if (input !== null && input !== undefined) input.value = ''
        })
      }

      function changeSkill (index, field, value) {
        setSkills(function (previous) {
          var next = previous.slice()
          next[index] = Object.assign({}, next[index], { [field]: value })
          return next
        })
      }

      function addSkill () {
        setSkills(function (previous) { return previous.concat([{ name: '', content: '' }]) })
      }

      function removeSkill (index) {
        setSkills(function (previous) {
          return previous.filter(function (_row, at) { return at !== index })
        })
      }

      function importSkill () {
        if (skillBusy || saving || readOnly) return
        var path = strOf(skillPath)
        setSkillNotice('')
        if (path === '') {
          setSkillNotice(t('edit.skillImportFailed', { message: t('import.emptyPath') }))
          return
        }
        setSkillBusy(true)
        postJson(API_BASE + '/skill-import', { id: cardId, path: path }).then(function () {
          return api(detailUrl(cardId, 'installed')).then(function (payload) {
            var rows = []
            var raw = payload !== null && Array.isArray(payload.skills) ? payload.skills : []
            for (var i = 0; i < raw.length; i++) {
              rows.push({
                name: strOf(raw[i] && raw[i].name),
                content: raw[i] !== null && typeof raw[i].content === 'string' ? raw[i].content : ''
              })
            }
            setSkills(rows)
            if (payload !== null && payload.card !== null && typeof payload.card === 'object') setDetailCard(payload.card)
            setSkillNotice(t('edit.skillImported'))
            setSkillPath('')
            return payload
          })
        }, function (err) {
          setSkillNotice(t('edit.skillImportFailed', { message: errorOf(err) }))
          return null
        }).then(function () { setSkillBusy(false) })
      }

      function submit () {
        if (saving || values === null || readOnly) return
        setFormError('')
        setNotice('')
        var displayName = strOf(values.displayName)
        if (displayName === '') { setFormError(t('create.requiredName')); return }
        if (strOf(values.roleText) === '') { setFormError(t('create.requiredRole')); return }
        var skillRows = []
        for (var i = 0; i < skills.length; i++) {
          var row = skills[i] !== null && typeof skills[i] === 'object' ? skills[i] : {}
          var name = strOf(row.name)
          var content = typeof row.content === 'string' ? row.content : ''
          if (name === '' && strOf(content) === '') continue
          if (name === '' || strOf(content) === '') { setFormError(t('edit.skillInvalid')); return }
          skillRows.push({ name: name, content: content })
        }
        var payload = {
          displayName: displayName,
          profession: strOf(values.profession),
          roleText: values.roleText,
          skills: skillRows
        }
        if (avatarDataUrl !== '') payload.avatarDataUrl = avatarDataUrl
        setSaving(true)
        props.onSave(detailCard, payload).then(function (accepted) {
          setSaving(false)
          if (accepted === true) {
            setAvatarDataUrl('')
            setNotice(t('studio.saved'))
            load()
          }
        }, function () { setSaving(false) })
      }

      if (phase === 'loading') {
        return el(Overlay, { t: t, title: t('detail.title'), onClose: props.onClose },
          el('p', { className: 'eh-hint' }, t('detail.loading')))
      }
      if (phase === 'error') {
        return el(Overlay, { t: t, title: t('detail.title'), onClose: props.onClose },
          el('div', { className: 'eh-notice', 'data-kind': 'error', role: 'alert' },
            t('edit.loadFailed') + '：' + error + ' ',
            el('button', { className: 'eh-btn eh-btn-sm', type: 'button', onClick: load }, t('page.retry'))))
      }

      var readOnly = scope === 'workbuddy' && detailCard.installed !== true
      var tags = listOfStrings(detailCard.tags)
      var sourceLabel = strOf(detailCard.sourceLabel)
      var categoryLabel = strOf(detailCard.categoryLabel)
      var avatarSrc = avatarDataUrl !== '' ? avatarDataUrl : strOf(detailCard.avatarUrl)
      var roleChars = values !== null && typeof values.roleText === 'string' ? values.roleText.length : 0
      var badgeNodes = []
      if (sourceLabel !== '') badgeNodes.push(el('span', { className: 'eh-badge', key: 'src' }, t('studio.source', { label: sourceLabel })))
      if (categoryLabel !== '') badgeNodes.push(el('span', { className: 'eh-badge', key: 'cat' }, t('studio.category', { label: categoryLabel })))
      badgeNodes.push(el('span', { className: 'eh-badge', key: 'skills' }, t('studio.skillsCount', { n: skills.length })))
      badgeNodes.push(el('span', { className: 'eh-badge', key: 'chars' }, t('studio.roleChars', { n: roleChars })))
      var tagNodes = []
      for (var ti = 0; ti < tags.length; ti++) tagNodes.push(el('span', { className: 'eh-tag', key: 'tag:' + ti }, tags[ti]))

      var header = el('div', { className: 'eh-studio-head' },
        el('div', { className: 'eh-studio-avatar' },
          avatarSrc !== ''
            ? el('img', { src: avatarSrc, alt: '' })
            : el('span', { 'aria-hidden': 'true' }, firstGlyph(nameOf(detailCard)))),
        el('div', { className: 'eh-studio-id' },
          el('div', { className: 'eh-studio-name-row' },
            el('h3', { className: 'eh-studio-name' }, nameOf(detailCard)),
            readOnly ? el('span', { className: 'eh-badge', 'data-kind': 'warn' }, t('studio.readonly')) : null),
          el('p', { className: 'eh-studio-sub' }, professionOf(detailCard) || strOf(detailCard.id)),
          el('div', { className: 'eh-studio-badges' }, badgeNodes),
          tagNodes.length > 0 ? el('div', { className: 'eh-studio-tags' }, tagNodes) : null),
        readOnly
          ? null
          : el('label', { className: 'eh-btn eh-btn-sm eh-studio-avatar-btn' },
              t('studio.changeAvatar'),
              el('input', {
                type: 'file',
                accept: 'image/png,image/jpeg,image/webp',
                style: { display: 'none' },
                onChange: onAvatarFile
              })))

      var body = el('div', { className: 'eh-studio-body' },
        el('p', { className: 'eh-hint' }, t(readOnly ? 'studio.previewHint' : 'studio.editHint')),
        notice !== '' ? el('div', { className: 'eh-notice', 'data-kind': 'ok', role: 'status' }, notice) : null,
        el(ExpertFormFields, {
          t: t,
          idPrefix: 'eh-studio',
          values: values,
          showAvatar: false,
          readOnly: readOnly,
          onChange: onChange,
          roleHint: t('create.roleHint'),
          avatarError: avatarError
        }),
        el(SkillsEditor, {
          t: t,
          skills: skills,
          skillPath: skillPath,
          skillBusy: skillBusy,
          skillNotice: skillNotice,
          readOnly: readOnly,
          onChangeSkill: changeSkill,
          onAddSkill: addSkill,
          onRemoveSkill: removeSkill,
          onPathChange: setSkillPath,
          onImport: importSkill
        }),
        formError !== '' ? el('p', { className: 'eh-form-error', role: 'alert' }, formError) : null,
        avatarError !== '' ? el('p', { className: 'eh-form-error', role: 'alert' }, avatarError) : null)

      var footer = [el('button', {
        key: 'close', className: 'eh-btn', type: 'button',
        onClick: props.onClose
      }, t('page.close'))]
      if (readOnly) {
        footer.push(el('button', {
          key: 'import', className: 'eh-btn', type: 'button', 'data-variant': 'primary',
          disabled: props.laneBusy === true || isBroken(detailCard),
          onClick: function () { props.onImport(detailCard) }
        }, t('studio.import')))
      } else {
        footer.push(el('button', {
          key: 'use', className: 'eh-btn', type: 'button',
          disabled: props.laneBusy === true || strOf(props.sessionId) === '',
          title: strOf(props.sessionId) === '' ? t('detail.noSession') : undefined,
          onClick: function () { props.onUse(detailCard) }
        }, t('studio.use')))
        footer.push(el('button', {
          key: 'save', className: 'eh-btn', type: 'button', 'data-variant': 'primary',
          disabled: saving || props.laneBusy === true,
          onClick: submit
        }, saving ? t('studio.saving') : t('studio.save')))
      }

      return el(Overlay, { t: t, title: t('detail.title'), onClose: props.onClose, footer: footer }, header, body)
    }

    /**
     * 统一专家详情面板：查看与编辑合一。
     * 卡片上只有「详情」一个入口；面板里点「保存修改」才落盘。
     */
    function ExpertStudioDialog (props) {
      var t = props.t
      var card = props.card !== null && props.card !== undefined ? props.card : {}
      var scope = props.scope === 'workbuddy' ? 'workbuddy' : 'installed'
      var cardId = strOf(card.id)
      var library = props.library === 'project' || strOf(card.library) === 'project' ? 'project' : 'global'
      var sessionId = strOf(props.sessionId)
      var workspace = strOf(props.workspace)
      var migrateOpenState = React.useState(false)
      var migrateOpen = migrateOpenState[0]
      var setMigrateOpen = migrateOpenState[1]
      var migrateWorkspaceState = React.useState('')
      var migrateWorkspace = migrateWorkspaceState[0]
      var setMigrateWorkspace = migrateWorkspaceState[1]
      var migrateBusyState = React.useState(false)
      var migrateBusy = migrateBusyState[0]
      var setMigrateBusy = migrateBusyState[1]
      var migrateErrorState = React.useState('')
      var migrateError = migrateErrorState[0]
      var setMigrateError = migrateErrorState[1]

      var phaseState = React.useState('loading')
      var phase = phaseState[0]
      var setPhase = phaseState[1]
      var errorState = React.useState('')
      var error = errorState[0]
      var setError = errorState[1]
      var detailState = React.useState(card)
      var detailCard = detailState[0]
      var setDetailCard = detailState[1]
      var valuesState = React.useState(null)
      var values = valuesState[0]
      var setValues = valuesState[1]
      var skillsState = React.useState([])
      var skills = skillsState[0]
      var setSkills = skillsState[1]
      var skillPathState = React.useState('')
      var skillPath = skillPathState[0]
      var setSkillPath = skillPathState[1]
      var skillBusyState = React.useState(false)
      var skillBusy = skillBusyState[0]
      var setSkillBusy = skillBusyState[1]
      var skillNoticeState = React.useState('')
      var skillNotice = skillNoticeState[0]
      var setSkillNotice = skillNoticeState[1]
      var avatarState = React.useState('')
      var avatarDataUrl = avatarState[0]
      var setAvatarDataUrl = avatarState[1]
      var avatarErrorState = React.useState('')
      var avatarError = avatarErrorState[0]
      var setAvatarError = avatarErrorState[1]
      var formErrorState = React.useState('')
      var formError = formErrorState[0]
      var setFormError = formErrorState[1]
      var savingState = React.useState(false)
      var saving = savingState[0]
      var setSaving = savingState[1]
      var noticeState = React.useState('')
      var notice = noticeState[0]
      var setNotice = noticeState[1]
      var baselineState = React.useState('')
      var baseline = baselineState[0]
      var setBaseline = baselineState[1]
      var confirmState = React.useState(false)
      var confirmDelete = confirmState[0]
      var setConfirmDelete = confirmState[1]

      var readOnly = scope === 'workbuddy' && detailCard.installed !== true

      function snapshotOf (nextValues, nextSkills, avatar) {
        return JSON.stringify({ values: nextValues, skills: nextSkills, avatar: avatar })
      }

      function load () {
        if (cardId === '') {
          setError('缺少专家 id')
          setPhase('error')
          return Promise.resolve(null)
        }
        setPhase('loading')
        setError('')
        return api(detailUrl(cardId, scope, library, sessionId, workspace)).then(function (payload) {
          var actual = payload !== null && payload.card !== null && typeof payload.card === 'object' ? payload.card : card
          var nextValues = {
            welcome: welcomeValues(actual),
            displayName: nameOf(actual),
            profession: strOf(actual.profession),
            description: strOf(actual.description),
            tags: listOfStrings(actual.tags).join(', '),
            quickPrompts: listOfStrings(actual.quickPrompts).join('\n'),
            roleText: payload !== null && typeof payload.roleText === 'string' ? payload.roleText : ''
          }
          var rows = []
          var raw = payload !== null && Array.isArray(payload.skills) ? payload.skills : []
          for (var i = 0; i < raw.length; i++) {
            rows.push({
              name: strOf(raw[i] && raw[i].name),
              content: raw[i] !== null && typeof raw[i].content === 'string' ? raw[i].content : ''
            })
          }
          setDetailCard(actual)
          setValues(nextValues)
          setSkills(rows)
          setBaseline(snapshotOf(nextValues, rows, ''))
          setPhase('ready')
          return payload
        }, function (err) {
          setError(errorOf(err))
          setPhase('error')
          return null
        })
      }

      React.useEffect(function () { load() }, [cardId, scope])

      React.useEffect(function () {
        if (!confirmDelete) return undefined
        var timer = setTimeout(function () { setConfirmDelete(false) }, 4000)
        return function () { clearTimeout(timer) }
      }, [confirmDelete])

      function onChange (field, value) {
        setValues(function (previous) {
          if (previous === null) return previous
          var next = Object.assign({}, previous)
          next[field] = value
          return next
        })
        if (formError !== '') setFormError('')
        if (notice !== '') setNotice('')
      }

      function onAvatarFile (event) {
        var input = event !== null && event !== undefined ? event.target : null
        var file = input !== null && input !== undefined && input.files ? input.files[0] : null
        readAvatarFile(file, t, function (dataUrl, message) {
          if (message !== '') setAvatarError(message)
          else {
            setAvatarError('')
            setAvatarDataUrl(dataUrl)
          }
          if (input !== null && input !== undefined) input.value = ''
        })
      }

      function changeSkill (index, field, value) {
        setSkills(function (previous) {
          var next = previous.slice()
          next[index] = Object.assign({}, next[index], { [field]: value })
          return next
        })
      }

      function addSkill () {
        setSkills(function (previous) { return previous.concat([{ name: '', content: '' }]) })
      }

      function removeSkill (index) {
        setSkills(function (previous) {
          return previous.filter(function (_row, at) { return at !== index })
        })
      }

      function importSkills (paths) {
        if (skillBusy || saving || readOnly) return Promise.resolve(false)
        var list = arrOf(paths)
          .map(function (value) { return strOf(value) })
          .filter(function (value) { return value !== '' })
        var previousCount = skills.length
        setSkillNotice('')
        if (list.length === 0) {
          setSkillNotice(t('edit.skillImportFailed', { message: t('import.emptyPath') }))
          return Promise.resolve(false)
        }
        setSkillBusy(true)
        return postJson(API_BASE + '/skill-import', {
          id: cardId,
          paths: list,
          library: library,
          sessionId: sessionId,
          workspace: workspace
        }).then(function (result) {
          return api(detailUrl(cardId, 'installed', library, sessionId, workspace)).then(function (payload) {
            var rows = []
            var raw = payload !== null && Array.isArray(payload.skills) ? payload.skills : []
            for (var i = 0; i < raw.length; i++) {
              rows.push({
                name: strOf(raw[i] && raw[i].name),
                content: raw[i] !== null && typeof raw[i].content === 'string' ? raw[i].content : ''
              })
            }
            setSkills(rows)
            // Importing a skill writes it to disk immediately, so fold the new
            // skill list into the baseline. Field edits made before the import
            // stay dirty; only the skills part is now known to be saved.
            try {
              var base = baseline !== '' ? JSON.parse(baseline) : null
              if (base !== null && typeof base === 'object') {
                base.skills = rows
                setBaseline(JSON.stringify(base))
              } else {
                setBaseline(snapshotOf(values, rows, avatarDataUrl))
              }
            } catch {
              setBaseline(snapshotOf(values, rows, avatarDataUrl))
            }
            if (payload !== null && payload.card !== null && typeof payload.card === 'object') setDetailCard(payload.card)
            var failed = arrOf(result !== null && result !== undefined ? result.failed : null)
            if (failed.length > 0) {
              var first = failed[0] !== null && failed[0] !== undefined ? failed[0] : {}
              setSkillNotice(t('skillPicker.importPartial', {
                done: arrOf(result !== null && result !== undefined ? result.imported : null).length,
                failed: failed.length,
                message: strOf(first.error)
              }))
            } else {
              var added = rows.length - previousCount
              setSkillNotice(t('skillPicker.importDone', { n: added > 0 ? added : list.length }))
            }
            setSkillPath('')
            return true
          })
        }, function (err) {
          setSkillNotice(t('edit.skillImportFailed', { message: errorOf(err) }))
          return false
        }).catch(function (err) {
          setSkillNotice(t('edit.skillImportFailed', { message: errorOf(err) }))
          return false
        }).then(function (ok) {
          setSkillBusy(false)
          return ok
        })
      }

      function importSkill () {
        var path = strOf(skillPath)
        if (path === '') {
          setSkillNotice(t('edit.skillImportFailed', { message: t('import.emptyPath') }))
          return
        }
        void importSkills([path])
      }

      function submit () {
        if (saving || values === null || readOnly) return
        setFormError('')
        setNotice('')
        var displayName = strOf(values.displayName)
        if (displayName === '') { setFormError(t('create.requiredName')); return }
        if (strOf(values.roleText) === '') { setFormError(t('create.requiredRole')); return }
        var skillRows = []
        for (var i = 0; i < skills.length; i++) {
          var row = skills[i] !== null && typeof skills[i] === 'object' ? skills[i] : {}
          var name = strOf(row.name)
          var content = typeof row.content === 'string' ? row.content : ''
          if (name === '' && strOf(content) === '') continue
          if (name === '' || strOf(content) === '') { setFormError(t('edit.skillInvalid')); return }
          skillRows.push({ name: name, content: content })
        }
        var payload = {
          displayName: displayName,
          profession: strOf(values.profession),
          roleText: values.roleText,
          skills: skillRows
        }
        if (avatarDataUrl !== '') payload.avatarDataUrl = avatarDataUrl
        setSaving(true)
        // An omitted skills field preserves the complete tree, including template files.
        if (baseline) {
          var original = JSON.parse(baseline)
          if (JSON.stringify(original.skills) === JSON.stringify(skills)) delete payload.skills
          if (original.values.roleText === values.roleText) delete payload.roleText
        }
        props.onSave(detailCard, Object.assign(payload, welcomePayload(values))).then(function (accepted) {
          setSaving(false)
          if (accepted === true) {
            setAvatarDataUrl('')
            setNotice(t('studio.saved'))
            load()
          }
        }, function () { setSaving(false) })
      }

      function requestDelete () {
        if (laneBusyNow()) return
        if (!confirmDelete) {
          setConfirmDelete(true)
          return
        }
        setConfirmDelete(false)
        if (typeof props.onDelete === 'function') props.onDelete(detailCard)
      }

      function laneBusyNow () {
        return props.laneBusy === true
      }

      if (phase === 'loading') {
        return el(Overlay, { t: t, title: t('detail.title'), onClose: props.onClose },
          el('p', { className: 'eh-hint' }, t('detail.loading')))
      }
      if (phase === 'error') {
        return el(Overlay, { t: t, title: t('detail.title'), onClose: props.onClose },
          el('div', { className: 'eh-notice', 'data-kind': 'error', role: 'alert' },
            t('edit.loadFailed') + '：' + error + ' ',
            el('button', { className: 'eh-btn eh-btn-sm', type: 'button', onClick: load }, t('page.retry'))))
      }

      var dirty = baseline !== '' && baseline !== snapshotOf(values, skills, avatarDataUrl)
      var tags = listOfStrings(detailCard.tags)
      var sourceLabel = strOf(detailCard.sourceLabel)
      var categoryLabel = strOf(detailCard.categoryLabel)
      var avatarSrc = avatarDataUrl !== '' ? avatarDataUrl : strOf(detailCard.avatarUrl)
      var roleChars = values !== null && typeof values.roleText === 'string' ? values.roleText.length : 0

      function field (key, label, placeholder, hint, rows, span) {
        var common = {
          className: rows !== undefined ? 'eh-textarea' : 'eh-input',
          readOnly: readOnly,
          placeholder: placeholder,
          value: values !== null && values[key] !== undefined && values[key] !== null ? values[key] : '',
          onChange: function (event) { onChange(key, event.target.value) }
        }
        return el('div', { className: 'eh-studio-field' + (span === true ? ' eh-span-2' : ''), key: key },
          label !== '' ? el('span', { className: 'eh-studio-label' }, label) : null,
          rows !== undefined
            ? el('textarea', Object.assign({ rows: rows }, common))
            : el('input', Object.assign({ type: 'text' }, common)),
          hint !== '' ? el('p', { className: 'eh-hint' }, hint) : null)
      }

      function section (title, extra) {
        var kids = Array.prototype.slice.call(arguments, 2)
        return el('section', { className: 'eh-studio-card' },
          el('div', { className: 'eh-studio-card-head' },
            el('h4', { className: 'eh-studio-h' }, title),
            extra !== null && extra !== undefined ? extra : null),
          kids)
      }

      var badgeNodes = []
      if (sourceLabel !== '') badgeNodes.push(el('span', { className: 'eh-badge', key: 'src' }, sourceLabel))
      if (categoryLabel !== '') badgeNodes.push(el('span', { className: 'eh-badge', key: 'cat' }, categoryLabel))
      badgeNodes.push(el('span', { className: 'eh-badge', key: 'skills' }, t('studio.skillsCount', { n: skills.length })))
      badgeNodes.push(el('span', { className: 'eh-badge', key: 'chars' }, t('studio.roleChars', { n: roleChars })))

      var hero = el('div', { className: 'eh-studio-hero' },
        el('div', { className: 'eh-studio-avatar' },
          avatarSrc !== ''
            ? el('img', { src: avatarSrc, alt: '' })
            : el('span', { 'aria-hidden': 'true' }, firstGlyph(nameOf(detailCard)))),
        el('div', { className: 'eh-studio-hero-main' },
          el('div', { className: 'eh-studio-name-row' },
            el('h3', { className: 'eh-studio-name' }, nameOf(detailCard)),
            readOnly ? el('span', { className: 'eh-badge', 'data-kind': 'warn' }, t('studio.readonly')) : null,
            dirty ? el('span', { className: 'eh-studio-dirty' }, t('studio.unsaved')) : null),
          el('p', { className: 'eh-studio-sub' }, professionOf(detailCard) || strOf(detailCard.id)),
          el('div', { className: 'eh-studio-badges' }, badgeNodes)),
        readOnly
          ? null
          : el('label', { className: 'eh-btn eh-btn-sm eh-studio-avatar-btn' },
              t('studio.changeAvatar'),
              el('input', {
                type: 'file',
                accept: 'image/png,image/jpeg,image/webp',
                style: { display: 'none' },
                onChange: onAvatarFile
              })))

      var body = el('div', { className: 'eh-studio-body' },
        el('p', { className: 'eh-hint eh-ai-hint' },
          readOnly
            ? t('studio.previewHint')
            : t('studio.aiEditHint', { name: nameOf(detailCard) })),
        section(t('studio.sectionProfile'),
          null,
          el('div', { className: 'eh-studio-form-grid' },
            field('displayName', t('create.displayName'), t('create.displayNamePlaceholder'), ''),
            field('profession', t('create.profession'), t('create.professionPlaceholder'), ''))),
        !readOnly && section('欢迎语与快捷指令', null, el(WelcomeEditor, { values: values, onChange: onChange, avatar: avatarSrc })),
        section(t('create.role'),
          el('span', { className: 'eh-studio-count' }, t('studio.roleChars', { n: roleChars })),
          field('roleText', '', t('create.rolePlaceholder'), t('create.roleHint'), 14)),
        el(SkillsEditor, {
          t: t,
          skills: skills,
          skillPath: skillPath,
          skillBusy: skillBusy,
          skillNotice: skillNotice,
          readOnly: readOnly,
          library: library,
          sessionId: sessionId,
          workspace: workspace,
          expertId: cardId,
          expertName: nameOf(detailCard),
          onChangeSkill: changeSkill,
          onAddSkill: addSkill,
          onRemoveSkill: removeSkill,
          onPathChange: setSkillPath,
          onImport: importSkill,
          onImportPaths: importSkills
        }),
        avatarError !== '' ? el('p', { className: 'eh-form-error', role: 'alert' }, avatarError) : null,
        notice !== '' ? el('div', { className: 'eh-notice', 'data-kind': 'ok', role: 'status' }, notice) : null,
        formError !== '' ? el('p', { className: 'eh-form-error', role: 'alert' }, formError) : null)

      var projectWorkspaces = arrOf(props.workspaces).filter(function (item) {
        return item !== null && typeof item === 'object' && item.available !== false
      })
      var migrateTargetLibrary = library === 'global' ? 'project' : 'global'
      var fallbackWorkspace = strOf(props.workspace)
      if (fallbackWorkspace === '' && projectWorkspaces.length > 0) fallbackWorkspace = strOf(projectWorkspaces[0].path)
      var migrateTargetWorkspace = library === 'global'
        ? (migrateWorkspace !== '' ? migrateWorkspace : fallbackWorkspace)
        : ''
      var migratePanel = migrateOpen && !readOnly
        ? el('div', { className: 'eh-migrate-panel' },
            el('p', { className: 'eh-hint' },
              t(library === 'global' ? 'studio.migrateToProjectHint' : 'studio.migrateToGlobalHint')),
            library === 'global'
              ? el('label', { className: 'eh-field' },
                  el('span', { className: 'eh-field-label' }, t('library.workspace')),
                  el('select', {
                    className: 'eh-select',
                    value: migrateTargetWorkspace,
                    'aria-label': t('library.workspace'),
                    disabled: migrateBusy,
                    onChange: function (event) { setMigrateWorkspace(event.target.value) }
                  }, projectWorkspaces.length === 0
                    ? [el('option', { key: 'none', value: '' }, t('library.noWorkspaces'))]
                    : projectWorkspaces.map(function (item) {
                        return el('option', { key: strOf(item.path), value: strOf(item.path) },
                          strOf(item.title) + ' — ' + (strOf(item.projectRoot) || strOf(item.path)))
                      })))
              : null,
            migrateError !== '' ? el('p', { className: 'eh-form-error', role: 'alert' }, migrateError) : null,
            el('div', { className: 'eh-migrate-actions' },
              el('button', {
                className: 'eh-btn eh-btn-sm', type: 'button', disabled: migrateBusy,
                onClick: function () { setMigrateOpen(false); setMigrateError('') }
              }, t('studio.migrateCancel')),
              el('button', {
                className: 'eh-btn eh-btn-sm', type: 'button', 'data-variant': 'primary',
                disabled: migrateBusy || (library === 'global' && migrateTargetWorkspace === ''),
                onClick: function () {
                  if (typeof props.onMigrate !== 'function') return
                  setMigrateBusy(true)
                  setMigrateError('')
                  Promise.resolve(props.onMigrate(detailCard, migrateTargetLibrary, migrateTargetWorkspace))
                    .catch(function (err) { setMigrateError(errorOf(err)) })
                    .then(function () { setMigrateBusy(false) })
                }
              }, migrateBusy ? t('studio.migrating') : t('studio.migrateConfirm'))))
        : null
      if (migratePanel !== null) {
        body = el('div', { className: 'eh-studio-body' }, body, migratePanel)
      }

      var footer = []
      if (!readOnly) {
        footer.push(el('button', {
          key: 'delete', className: 'eh-btn eh-btn-sm eh-studio-danger', type: 'button',
          'data-variant': 'danger',
          disabled: laneBusyNow(),
          onClick: requestDelete
        }, confirmDelete ? t('studio.confirmDelete') : t('studio.delete')))
      }
      footer.push(el('button', { key: 'close', className: 'eh-btn', type: 'button', onClick: props.onClose }, t('page.close')))
      if (!readOnly && scope === 'installed') {
        footer.push(el('button', {
          key: 'migrate', className: 'eh-btn eh-btn-sm', type: 'button',
          disabled: laneBusyNow() || migrateBusy,
          onClick: function () { setMigrateOpen(!migrateOpen); setMigrateError('') }
        }, t(library === 'global' ? 'studio.migrateToProject' : 'studio.migrateToGlobal')))
      }
      if (readOnly) {
        footer.push(el('button', {
          key: 'import', className: 'eh-btn', type: 'button', 'data-variant': 'primary',
          disabled: laneBusyNow() || isBroken(detailCard),
          onClick: function () { props.onImport(detailCard) }
        }, t('studio.import')))
      } else {
        footer.push(el('button', {
          key: 'use', className: 'eh-btn', type: 'button',
          disabled: laneBusyNow() || strOf(props.sessionId) === '',
          title: strOf(props.sessionId) === '' ? t('detail.noSession') : undefined,
          onClick: function () { props.onUse(detailCard) }
        }, t('studio.use')))
        footer.push(el('button', {
          key: 'save', className: 'eh-btn', type: 'button', 'data-variant': 'primary',
          disabled: saving || !dirty || laneBusyNow(),
          onClick: submit
        }, saving ? t('studio.saving') : t('studio.save')))
      }

      return el(Overlay, { t: t, title: t('detail.title'), onClose: props.onClose, footer: footer },
        el('div', { className: 'eh-studio' }, hero, body))
    }

    /** Skill card preview: strip frontmatter, collapse whitespace. */
    function skillPreview (content) {
      var body = strOf(content)
      if (body.indexOf('---') === 0) {
        var end = body.indexOf('\n---', 3)
        if (end >= 0) body = body.slice(end + 4)
      }
      return body.replace(/\s+/g, ' ').trim().slice(0, 90)
    }

    /**
     * 本机技能选择器：自动扫描各 agent 的 skills 目录，支持搜索/来源筛选/多选。
     */
    function SkillPicker (props) {
      var t = props.t
      var open = props.open === true
      var itemsState = React.useState([])
      var items = itemsState[0]
      var setItems = itemsState[1]
      var loadingState = React.useState(false)
      var loading = loadingState[0]
      var setLoading = loadingState[1]
      var errorState = React.useState('')
      var error = errorState[0]
      var setError = errorState[1]
      var queryState = React.useState('')
      var query = queryState[0]
      var setQuery = queryState[1]
      var sourceState = React.useState('all')
      var source = sourceState[0]
      var setSource = sourceState[1]
      var selectedState = React.useState({})
      var selected = selectedState[0]
      var setSelected = selectedState[1]
      var busyState = React.useState(false)
      var busy = busyState[0]
      var setBusy = busyState[1]
      var tickState = React.useState(0)
      var tick = tickState[0]
      var setTick = tickState[1]

      React.useEffect(function () {
        if (!open) return undefined
        var alive = true
        setLoading(true)
        setError('')
        setSelected({})
        var params = ['library=' + encodeURIComponent(props.library === 'project' ? 'project' : 'global')]
        if (strOf(props.sessionId) !== '') params.push('sessionId=' + encodeURIComponent(strOf(props.sessionId)))
        if (strOf(props.workspace) !== '') params.push('workspace=' + encodeURIComponent(strOf(props.workspace)))
        if (strOf(props.expertId) !== '') params.push('id=' + encodeURIComponent(strOf(props.expertId)))
        api(API_BASE + '/skill-sources?' + params.join('&')).then(function (payload) {
          if (!alive) return
          setItems(arrOf(payload !== null && payload !== undefined ? payload.items : null))
          setLoading(false)
        }, function (err) {
          if (!alive) return
          setError(t('skillPicker.failed', { message: errorOf(err) }))
          setLoading(false)
        })
        return function () { alive = false }
      }, [open, props.library, props.sessionId, props.workspace, props.expertId, tick])

      React.useEffect(function () {
        if (!open || typeof document === 'undefined' || document === null) return undefined
        var onKeyDown = function (event) {
          if (event === null || event === undefined || event.key !== 'Escape') return
          // Capture phase: the dialog overlay also listens for Escape on
          // document. Without stopping it here, one Esc would close both the
          // picker and the whole expert dialog.
          if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation()
          else if (typeof event.stopPropagation === 'function') event.stopPropagation()
          props.onClose()
        }
        document.addEventListener('keydown', onKeyDown, true)
        return function () { document.removeEventListener('keydown', onKeyDown, true) }
      }, [open])

      if (!open) return null

      var pending = arrOf(props.pendingPaths)
      var current = arrOf(props.currentSkills)
      var sourceMap = {}
      var sourceList = []
      for (var i = 0; i < items.length; i++) {
        var label = strOf(items[i].sourceLabel) || strOf(items[i].source)
        if (label !== '' && sourceMap[label] === undefined) {
          sourceMap[label] = true
          sourceList.push(label)
        }
      }
      sourceList.sort()
      var q = strOf(query).toLowerCase()
      var filtered = []
      for (var j = 0; j < items.length; j++) {
        var item = items[j]
        var itemLabel = strOf(item.sourceLabel) || strOf(item.source)
        if (source !== 'all' && itemLabel !== source) continue
        if (q !== '') {
          var hay = (strOf(item.name) + ' ' + strOf(item.description) + ' ' + strOf(item.path) + ' ' + itemLabel).toLowerCase()
          if (hay.indexOf(q) < 0) continue
        }
        filtered.push(item)
      }

      function isAdded (item) {
        if (item.imported === true) return true
        var name = strOf(item.name).toLowerCase()
        var importName = strOf(item.importName).toLowerCase()
        for (var k = 0; k < current.length; k++) {
          var existing = strOf(current[k]).toLowerCase()
          if (existing === name || (importName !== '' && existing === importName)) return true
        }
        for (var p = 0; p < pending.length; p++) {
          if (strOf(pending[p]) === strOf(item.path)) return true
        }
        return false
      }

      function toggle (item) {
        if (isAdded(item) || busy) return
        setSelected(function (previous) {
          var next = Object.assign({}, previous)
          if (next[item.path] === true) delete next[item.path]
          else next[item.path] = true
          return next
        })
      }

      var selectedCount = Object.keys(selected).length

      function confirm () {
        if (busy || selectedCount === 0) return
        var paths = Object.keys(selected)
        setBusy(true)
        Promise.resolve(props.onConfirm(paths)).then(function () {
          setBusy(false)
          props.onClose()
        }, function () {
          setBusy(false)
          props.onClose()
        })
      }

      var rows = []
      for (var r = 0; r < filtered.length; r++) {
        var entry = filtered[r]
        var added = isAdded(entry)
        var checked = selected[entry.path] === true
        rows.push(el('label', {
          className: 'eh-picker-item',
          key: strOf(entry.path) + ':' + r,
          'data-added': added ? 'true' : undefined
        },
          el('input', {
            type: 'checkbox',
            checked: added ? true : checked,
            disabled: added || busy,
            onChange: (function (actual) { return function () { toggle(actual) } })(entry)
          }),
          el('span', { className: 'eh-picker-main' },
            el('span', { className: 'eh-picker-name' },
              strOf(entry.name) || t('skill.untitled'),
              added ? el('span', { className: 'eh-picker-added' }, t('skillPicker.added')) : null),
            el('span', { className: 'eh-picker-desc' }, strOf(entry.description) || t('skillPicker.noDescription')),
            el('span', { className: 'eh-picker-meta' },
              el('span', { className: 'eh-badge' }, strOf(entry.sourceLabel) || strOf(entry.source)),
              el('span', { className: 'eh-badge' }, t(entry.scope === 'project' ? 'skillPicker.project' : 'skillPicker.global')),
              el('code', { className: 'eh-picker-path' }, strOf(entry.pathLabel) || strOf(entry.path))))))
      }

      return el('div', {
        className: 'eh-picker-backdrop',
        onMouseDown: function (event) {
          if (event.target === event.currentTarget) props.onClose()
        }
      },
        el('div', {
          className: 'eh-picker',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('skillPicker.title')
        },
          el('div', { className: 'eh-picker-head' },
            el('div', null,
              el('h3', { className: 'eh-picker-title' }, t('skillPicker.title')),
              el('p', { className: 'eh-hint' }, t('skillPicker.subtitle'))),
            el('button', {
              className: 'eh-btn eh-btn-sm', type: 'button', disabled: busy,
              onClick: props.onClose
            }, t('skillPicker.close'))),
          el('div', { className: 'eh-picker-tools' },
            el('input', {
              className: 'eh-input',
              type: 'search',
              value: query,
              placeholder: t('skillPicker.search'),
              'aria-label': t('skillPicker.search'),
              onChange: function (event) { setQuery(event.target.value) }
            }),
            el('select', {
              className: 'eh-select',
              value: source,
              'aria-label': t('skillPicker.allSources'),
              onChange: function (event) { setSource(event.target.value) }
            },
              el('option', { value: 'all' }, t('skillPicker.allSources')),
              sourceList.map(function (label) {
                return el('option', { key: label, value: label }, label)
              })),
            el('button', {
              className: 'eh-btn eh-btn-sm', type: 'button', disabled: loading || busy,
              onClick: function () { setTick(function (n) { return n + 1 }) }
            }, t('skillPicker.refresh'))),
          error !== '' ? el('p', { className: 'eh-form-error', role: 'alert' }, error) : null,
          loading
            ? el('div', { className: 'eh-picker-empty' }, t('skillPicker.loading'))
            : filtered.length === 0
              ? el('div', { className: 'eh-picker-empty' },
                  items.length === 0 ? t('skillPicker.empty') : t('skillPicker.noMatch'),
                  el('span', { className: 'eh-hint' },
                    items.length === 0 ? t('skillPicker.emptyHint') : t('skillPicker.noMatchHint')))
              : el('div', { className: 'eh-picker-list' }, rows),
          el('div', { className: 'eh-picker-foot' },
            el('span', { className: 'eh-hint' }, t('skillPicker.selected', { n: selectedCount })),
            el('button', { className: 'eh-btn', type: 'button', disabled: busy, onClick: props.onClose }, t('skillPicker.cancel')),
            el('button', {
              className: 'eh-btn', type: 'button', 'data-variant': 'primary',
              disabled: busy || selectedCount === 0,
              onClick: confirm
            }, busy ? t('skillPicker.importing') : t('skillPicker.import')))))
    }

    /**
     * 技能编辑器：卡片式折叠列表，新建/编辑/预览共用。
     */
    function SkillsEditor (props) {
      var t = props.t
      var skills = arrOf(props.skills)
      var paths = arrOf(props.paths)
      var skillPath = strOf(props.skillPath)
      var skillNotice = strOf(props.skillNotice)
      var readOnly = props.readOnly === true
      var openState = React.useState({})
      var open = openState[0]
      var setOpen = openState[1]
      var pickerOpenState = React.useState(false)
      var pickerOpen = pickerOpenState[0]
      var setPickerOpen = pickerOpenState[1]

      function toggle (key) {
        setOpen(function (previous) {
          var next = Object.assign({}, previous)
          next[key] = !previous[key]
          return next
        })
      }

      function handleAdd () {
        var index = skills.length
        setOpen(function (previous) {
          var next = Object.assign({}, previous)
          next['skill:' + index] = true
          return next
        })
        if (typeof props.onAddSkill === 'function') props.onAddSkill()
      }

      var cards = []
      for (var i = 0; i < skills.length; i++) {
        var row = skills[i] !== null && typeof skills[i] === 'object' ? skills[i] : {}
        var content = typeof row.content === 'string' ? row.content : ''
        var key = 'skill:' + i
        var isOpen = open[key] === true || (strOf(row.name) === '' && strOf(content) === '')
        var title = strOf(row.name) || t('skill.untitled')
        var preview = skillPreview(content)
        cards.push(el('div', {
          className: 'eh-skill-card',
          key: key,
          'data-open': isOpen ? 'true' : undefined
        },
          el('div', { className: 'eh-skill-card-head' },
            el('button', {
              className: 'eh-skill-toggle',
              type: 'button',
              'aria-expanded': isOpen ? 'true' : 'false',
              onClick: (function (k) { return function () { toggle(k) } })(key)
            },
              el('span', { className: 'eh-skill-chevron', 'aria-hidden': 'true' }, el(Icon, { name: isOpen ? 'chevronDown' : 'chevronRight', size: 12 })),
              el('span', { className: 'eh-skill-titles' },
                el('span', { className: 'eh-skill-title' }, title),
                el('span', { className: 'eh-skill-desc' }, preview !== '' ? preview : t('skill.noContent'))),
              el('span', { className: 'eh-skill-count' }, t('skill.chars', { n: content.length }))),
            readOnly
              ? null
              : el('button', {
                  className: 'eh-btn eh-btn-sm', type: 'button', 'data-variant': 'danger',
                  onClick: (function (at) { return function () { props.onRemoveSkill(at) } })(i)
                }, t('page.delete'))),
          isOpen
            ? el('div', { className: 'eh-skill-card-body' },
                readOnly
                  ? null
                  : el('div', { className: 'eh-studio-field' },
                      el('span', { className: 'eh-studio-label' }, t('skill.nameLabel')),
                      el('input', {
                        className: 'eh-input',
                        type: 'text',
                        value: row.name !== undefined ? row.name : '',
                        placeholder: t('edit.skillNamePlaceholder'),
                        onChange: (function (at) {
                          return function (event) { props.onChangeSkill(at, 'name', event.target.value) }
                        })(i)
                      })),
                el('textarea', {
                  className: 'eh-textarea',
                  rows: 8,
                  readOnly: readOnly,
                  value: content,
                  placeholder: t('edit.skillContentPlaceholder'),
                  onChange: (function (at) {
                    return function (event) { props.onChangeSkill(at, 'content', event.target.value) }
                  })(i)
                }))
            : null))
      }

      var pathNodes = []
      for (var p = 0; p < paths.length; p++) {
        pathNodes.push(el('li', { className: 'eh-trash-item', key: 'path:' + p },
          el('code', { className: 'eh-source-path' }, strOf(paths[p])),
          el('button', {
            className: 'eh-btn eh-btn-sm', type: 'button', 'data-variant': 'danger',
            onClick: (function (at) { return function () { props.onRemovePath(at) } })(p)
          }, t('page.delete'))))
      }

      return el('div', { className: 'eh-studio-card' },
        el('div', { className: 'eh-studio-card-head' },
          el('h4', { className: 'eh-studio-h' }, t('edit.skillsTitle')),
          el('span', { className: 'eh-studio-count' }, t('studio.skillsCount', { n: skills.length }))),
        el('p', { className: 'eh-hint' }, t(props.paths !== undefined ? 'create.skillsHint' : 'edit.skillsHint')),
        cards.length > 0
          ? el('div', { className: 'eh-skill-cards' }, cards)
          : el('p', { className: 'eh-hint' }, t('edit.skillsEmpty')),
        readOnly
          ? null
          : el('button', { className: 'eh-skill-add', type: 'button', onClick: handleAdd },
              el(Icon, { name: 'plus', size: 12 }), ' ', t('edit.addSkill')),
        readOnly
          ? null
          : el('div', { className: 'eh-skill-actions' },
              el('button', {
                className: 'eh-btn', type: 'button',
                disabled: props.skillBusy === true,
                onClick: function () { setPickerOpen(true) }
              },
                props.skillBusy === true
                  ? el('span', { className: 'eh-spin', 'aria-hidden': 'true' })
                  : el(Icon, { name: 'plus', size: 12 }),
                ' ', t('skillPicker.choose'))),
        readOnly
          ? null
          : el('details', { className: 'eh-skill-manual' },
              el('summary', null, t('edit.skillManual')),
              el('p', { className: 'eh-hint' }, t('edit.skillManualHint')),
              el('div', { className: 'eh-skill-import' },
                el('input', {
                  className: 'eh-input',
                  type: 'text',
                  value: skillPath,
                  placeholder: t('edit.skillPathPlaceholder'),
                  onChange: function (event) { props.onPathChange(event.target.value) }
                }),
                el('button', {
                  className: 'eh-btn', type: 'button',
                  disabled: props.skillBusy === true,
                  onClick: props.paths !== undefined ? props.onAddPath : props.onImport
                },
                  props.skillBusy === true ? el('span', { className: 'eh-spin', 'aria-hidden': 'true' }) : null,
                  props.skillBusy === true
                    ? t('edit.skillImporting')
                    : t(props.paths !== undefined ? 'create.addSkillPath' : 'edit.skillImport')))),
        pathNodes.length > 0
          ? el('ul', { className: 'eh-trash-list' }, pathNodes)
          : null,
        el('p', { className: 'eh-hint eh-ai-hint' },
          t('edit.skillsAiHint', { name: strOf(props.expertName) || t('studio.thisExpert') })),
        skillNotice !== '' ? el('p', { className: 'eh-hint' }, skillNotice) : null,
        pickerOpen
          ? el(SkillPicker, {
              t: t,
              open: true,
              library: props.library,
              sessionId: props.sessionId,
              workspace: props.workspace,
              expertId: props.expertId,
              pendingPaths: paths,
              currentSkills: skills.map(function (row) { return strOf(row.name) }).filter(function (name) { return name !== '' }),
              onClose: function () { setPickerOpen(false) },
              onConfirm: function (selectedPaths) {
                if (props.paths !== undefined && typeof props.onAddPaths === 'function') {
                  props.onAddPaths(selectedPaths)
                  return true
                }
                if (typeof props.onImportPaths === 'function') return props.onImportPaths(selectedPaths)
                return false
              }
            })
          : null)
    }

    function CreateForm (props) {
      var t = props.t
      var valuesState = React.useState(emptyFormValues)
      var values = valuesState[0]
      var setValues = valuesState[1]
      var idTouchedRef = React.useRef(false)
      var submittingState = React.useState(false)
      var submitting = submittingState[0]
      var setSubmitting = submittingState[1]
      var formErrorState = React.useState('')
      var formError = formErrorState[0]
      var setFormError = formErrorState[1]
      var avatarState = React.useState('')
      var avatarDataUrl = avatarState[0]
      var setAvatarDataUrl = avatarState[1]
      var avatarErrorState = React.useState('')
      var avatarError = avatarErrorState[0]
      var setAvatarError = avatarErrorState[1]
      var skillsState = React.useState([])
      var skills = skillsState[0]
      var setSkills = skillsState[1]
      var skillPathState = React.useState('')
      var skillPath = skillPathState[0]
      var setSkillPath = skillPathState[1]
      var pendingPathsState = React.useState([])
      var pendingPaths = pendingPathsState[0]
      var setPendingPaths = pendingPathsState[1]

      function onChange (field, value) {
        setValues(function (previous) {
          var next = Object.assign({}, previous)
          next[field] = value
          if (field === 'displayName' && !idTouchedRef.current) {
            next.id = slugifyInput(value)
          }
          return next
        })
        if (formError !== '') setFormError('')
      }

      function onIdChange (value) {
        idTouchedRef.current = strOf(value) !== ''
        onChange('id', value)
      }

      function onAvatarFile (event) {
        var input = event !== null && event !== undefined ? event.target : null
        var file = input !== null && input !== undefined && input.files ? input.files[0] : null
        readAvatarFile(file, t, function (dataUrl, message) {
          if (message !== '') {
            setAvatarError(message)
          } else {
            setAvatarError('')
            setAvatarDataUrl(dataUrl)
          }
          if (input !== null && input !== undefined) input.value = ''
        })
      }

      function changeSkillRow (index, field, value) {
        setSkills(function (previous) {
          var next = previous.slice()
          var row = Object.assign({}, next[index])
          row[field] = value
          next[index] = row
          return next
        })
        if (formError !== '') setFormError('')
      }

      function addSkillRow () {
        setSkills(function (previous) { return previous.concat([{ name: '', content: '' }]) })
      }

      function removeSkillRow (index) {
        setSkills(function (previous) {
          return previous.filter(function (_row, at) { return at !== index })
        })
      }

      function addSkillPath () {
        var path = strOf(skillPath)
        if (path === '') {
          setFormError(t('import.emptyPath'))
          return
        }
        setPendingPaths(function (previous) {
          return previous.includes(path) ? previous : previous.concat([path])
        })
        setSkillPath('')
        if (formError !== '') setFormError('')
      }

      function addSkillPaths (paths) {
        var list = arrOf(paths).map(function (value) { return strOf(value) }).filter(function (value) { return value !== '' })
        if (list.length === 0) return
        setPendingPaths(function (previous) {
          var next = previous.slice()
          for (var i = 0; i < list.length; i++) {
            if (!next.includes(list[i])) next.push(list[i])
          }
          return next
        })
        if (formError !== '') setFormError('')
      }

      function removeSkillPath (index) {
        setPendingPaths(function (previous) {
          return previous.filter(function (_path, at) { return at !== index })
        })
      }

      function submit () {
        if (submitting) return
        setFormError('')
        var displayName = strOf(values.displayName)
        var roleText = values.roleText
        if (displayName === '') {
          setFormError(t('create.requiredName'))
          return
        }
        if (strOf(roleText) === '') {
          setFormError(t('create.requiredRole'))
          return
        }
        // id 总是显式发送：用户没改过时就是表单里显示的自动 id（与 host
        // 的 slugify 同算法），host 按显式 id 处理并在冲突时追加 -2/-3。
        var id = strOf(values.id)
        if (id === '') id = slugifyInput(displayName)
        if (!ID_RE.test(id)) {
          setFormError(t('create.idInvalid'))
          return
        }
        var skillRows = []
        for (var si = 0; si < skills.length; si++) {
          var row = skills[si] !== null && typeof skills[si] === 'object' ? skills[si] : {}
          var skillName = strOf(row.name)
          var skillContent = typeof row.content === 'string' ? row.content : ''
          if (skillName === '' && strOf(skillContent) === '') continue
          if (skillName === '' || strOf(skillContent) === '') {
            setFormError(t('edit.skillInvalid'))
            return
          }
          skillRows.push({ name: skillName, content: skillContent })
        }
        var expert = {
          id: id,
          displayName: displayName,
          profession: strOf(values.profession),
          roleText: roleText,
          skills: skillRows,
          skillPaths: pendingPaths
        }
        var input = { expert: Object.assign(expert, welcomePayload(values)) }
        if (avatarDataUrl !== '') input.avatarDataUrl = avatarDataUrl
        setSubmitting(true)
        props.onCreate(input).then(function (accepted) {
          setSubmitting(false)
          if (accepted === true) {
            idTouchedRef.current = false
            setValues(emptyFormValues())
            setAvatarDataUrl('')
            setAvatarError('')
            setSkills([])
            setPendingPaths([])
            setSkillPath('')
          }
        }, function () {
          setSubmitting(false)
        })
      }

      return el('div', { className: 'eh-panel-card' },
        el('h3', { className: 'eh-card-title' }, t('create.title')),
        el('p', { className: 'eh-hint' }, t('create.subtitle')),
        el('p', { className: 'eh-hint eh-ai-hint' }, t('create.aiEditHint')),
        el(ExpertFormFields, {
          t: t,
          idPrefix: 'eh-create',
          values: values,
          showId: true,
          onChange: onChange,
          onIdChange: onIdChange,
          avatarUrl: avatarDataUrl,
          avatarError: avatarError,
          roleHint: t('create.roleHint'),
          avatarHint: t('create.avatarHint'),
          onAvatarFile: onAvatarFile,
          onAvatarClear: function () {
            setAvatarDataUrl('')
            setAvatarError('')
          }
        }),
        el(SkillsEditor, {
          t: t,
          skills: skills,
          paths: pendingPaths,
          skillPath: skillPath,
          library: props.library,
          sessionId: props.sessionId,
          workspace: props.workspace,
          expertName: strOf(values.displayName) || t('studio.thisExpert'),
          onChangeSkill: changeSkillRow,
          onAddSkill: addSkillRow,
          onRemoveSkill: removeSkillRow,
          onPathChange: setSkillPath,
          onAddPath: addSkillPath,
          onAddPaths: addSkillPaths,
          onRemovePath: removeSkillPath
        }),
        formError !== '' ? el('p', { className: 'eh-form-error', role: 'alert' }, formError) : null,
        el('div', { className: 'eh-form-actions' },
          el('button', {
            className: 'eh-btn', type: 'button',
            'data-variant': 'primary',
            disabled: submitting || props.laneBusy === true,
            onClick: submit
          }, submitting ? t('create.submitting') : t('create.submit'))))
    }

    /** 新建与编辑共用的字段组（受控）。 */
    function ExpertFormFields (props) {
      var t = props.t
      var values = props.values !== null && props.values !== undefined ? props.values : emptyFormValues()
      var prefix = props.idPrefix || 'eh-form'
      var avatarUrl = props.avatarUrl !== undefined && props.avatarUrl !== null ? props.avatarUrl : ''
      var readOnly = props.readOnly === true

      function textField (key, label, placeholder, hint) {
        return el('div', { className: 'eh-field', key: key },
          el('label', { className: 'eh-label', htmlFor: prefix + '-' + key }, label),
          el('input', {
            id: prefix + '-' + key,
            className: 'eh-input',
            type: 'text',
            readOnly: readOnly,
            value: values[key] !== undefined && values[key] !== null ? values[key] : '',
            placeholder: placeholder,
            onChange: function (event) {
              if (readOnly) return
              if (key === 'id' && typeof props.onIdChange === 'function') props.onIdChange(event.target.value)
              else props.onChange(key, event.target.value)
            }
          }),
          hint !== '' ? el('p', { className: 'eh-hint' }, hint) : null)
      }

      function areaField (key, label, placeholder, hint, rows, extraClass) {
        return el('div', { className: 'eh-field', key: key },
          el('label', { className: 'eh-label', htmlFor: prefix + '-' + key }, label),
          el('textarea', {
            id: prefix + '-' + key,
            className: 'eh-textarea' + (extraClass !== undefined ? ' ' + extraClass : ''),
            rows: rows,
            readOnly: readOnly,
            value: values[key] !== undefined && values[key] !== null ? values[key] : '',
            placeholder: placeholder,
            onChange: function (event) { if (!readOnly) props.onChange(key, event.target.value) }
          }),
          hint !== '' ? el('p', { className: 'eh-hint' }, hint) : null)
      }

      var avatarField = props.showAvatar === false
        ? null
        : el('div', { className: 'eh-field' },
            el('span', { className: 'eh-label' }, t('create.avatar')),
            el('div', { className: 'eh-avatar-row' },
              avatarUrl !== ''
                ? el('img', { className: 'eh-avatar-preview', src: avatarUrl, alt: '' })
                : el('span', { className: 'eh-avatar-preview', 'aria-hidden': 'true' }, firstGlyph(values.displayName)),
              readOnly
                ? null
                : el('div', { className: 'eh-avatar-actions' },
                    el('input', {
                      className: 'eh-file',
                      type: 'file',
                      accept: 'image/png,image/jpeg,image/webp',
                      'aria-label': t('create.avatarPick'),
                      onChange: props.onAvatarFile
                    }),
                    props.onAvatarClear !== undefined && avatarUrl !== ''
                      ? el('button', {
                          className: 'eh-btn eh-btn-sm', type: 'button',
                          onClick: props.onAvatarClear
                        }, t('create.avatarClear'))
                      : null)),
            el('p', { className: 'eh-hint' },
              props.avatarHint !== undefined ? props.avatarHint : t('create.avatarHint')),
            props.avatarError !== undefined && props.avatarError !== ''
              ? el('p', { className: 'eh-form-error' }, props.avatarError)
              : null)

      return el('div', { className: 'eh-form' },
        el('div', { className: 'eh-form-row' },
          textField('displayName', t('create.displayName'), t('create.displayNamePlaceholder'), ''),
          textField('profession', t('create.profession'), t('create.professionPlaceholder'), '')),
        props.showId === true
          ? textField('id', t('create.id'), '', t('create.idHint'))
          : null,
        props.showId === true && !readOnly && el(WelcomeEditor, { values: values, onChange: props.onChange, avatar: avatarUrl }),
        areaField('roleText', t('create.role'), t('create.rolePlaceholder'),
          props.roleHint !== undefined ? props.roleHint : t('create.roleHint'), 8, 'eh-role-input'),
        avatarField)
    }

    // ── AI 导入提示卡（网页/在线内容交给 AI）────────────────────────────

    function AiImportCard (props) {
      var t = props.t
      var copiedState = React.useState(false)
      var copied = copiedState[0]
      var setCopied = copiedState[1]

      function markCopied () {
        setCopied(true)
        window.setTimeout(function () { setCopied(false) }, 2200)
      }

      function copy () {
        var template = t('import.aiTemplate')
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(template).then(markCopied, function () {
              if (typeof props.onCopied === 'function') props.onCopied()
            })
            return
          }
        } catch (error) {
          // fall through to the legacy path
        }
        try {
          var area = document.createElement('textarea')
          area.value = template
          area.style.position = 'fixed'
          area.style.opacity = '0'
          document.body.appendChild(area)
          area.select()
          var ok = document.execCommand && document.execCommand('copy')
          document.body.removeChild(area)
          if (ok === true) markCopied()
          else if (typeof props.onCopied === 'function') props.onCopied()
        } catch (error) {
          if (typeof props.onCopied === 'function') props.onCopied()
        }
      }

      return el('div', { className: 'eh-panel-card eh-ai-import' },
        el('h3', { className: 'eh-card-title' }, t('import.aiTitle')),
        el('p', { className: 'eh-hint' }, t('import.aiBody')),
        el('ol', { className: 'eh-ai-steps' },
          el('li', null, t('import.aiStep1')),
          el('li', null, t('import.aiStep2')),
          el('li', null, t('import.aiStep3')),
          el('li', null, t('import.aiStep4'))),
        el('p', { className: 'eh-hint' }, t('import.aiSpecHint')),
        el('p', { className: 'eh-ai-example' }, t('import.aiExample')),
        el('div', { className: 'eh-form-actions' },
          el('button', {
            className: 'eh-btn', type: 'button', 'data-variant': 'primary',
            onClick: copy
          }, copied ? t('import.aiCopied') : t('import.aiCopy'))))
    }

    // ── 导入盒（本机路径）────────────────────────────────────────────────

    function ImportBox (props) {
      var t = props.t
      var valueState = React.useState('')
      var value = valueState[0]
      var setValue = valueState[1]
      var localErrorState = React.useState('')
      var localError = localErrorState[0]
      var setLocalError = localErrorState[1]
      var resultState = React.useState(null)
      var result = resultState[0]
      var setResult = resultState[1]
      var busyKey = props.busyKey !== undefined ? props.busyKey : ''
      var working = busyKey === 'import-path'

      function submit () {
        if (working) return
        var trimmed = strOf(value)
        setLocalError('')
        if (trimmed === '') {
          setLocalError(t('import.emptyPath'))
          return
        }
        setResult(null)
        props.onImport(trimmed).then(function (value) {
          if (value !== null && value !== undefined) setResult(value)
        })
      }

      var resultView = null
      if (result !== null) {
        var imported = arrOf(result.imported)
        var warnings = arrOf(result.warnings)
        var importedNodes = []
        for (var i = 0; i < imported.length; i++) {
          var item = imported[i]
          var id = strOf(item && item.id)
          var dir = strOf(item && item.dir)
          importedNodes.push(el('li', { key: 'i:' + i },
            dir !== '' ? id + ' → ' + dir : id))
        }
        var warningNodes = []
        for (var j = 0; j < warnings.length; j++) {
          warningNodes.push(el('li', { key: 'w:' + j }, String(warnings[j])))
        }
        resultView = el('div', { className: 'eh-import-result' },
          el('p', { className: 'eh-result-title' }, t('import.result')),
          el('p', { className: 'eh-result-title' }, t('import.resultNew', { n: imported.length })),
          importedNodes.length > 0 ? el('ul', { className: 'eh-result-list' }, importedNodes) : null,
          importedNodes.length === 0 && warningNodes.length === 0
            ? el('span', { className: 'eh-hint' }, t('import.none'))
            : null,
          warningNodes.length > 0
            ? el('div', { className: 'eh-result-warns' },
                el('p', { className: 'eh-hint' }, t('import.warnings', { n: warnings.length })),
                el('ul', { className: 'eh-result-list' }, warningNodes))
            : null)
      }

      return el('div', { className: 'eh-panel-card' },
        el('h3', { className: 'eh-card-title' }, t('import.title')),
        el('p', { className: 'eh-hint' }, t('import.subtitle')),
        el('div', { className: 'eh-field' },
          el('label', { className: 'eh-label', htmlFor: 'eh-import-path' }, t('import.pathLabel')),
          el('input', {
            id: 'eh-import-path',
            className: 'eh-input',
            type: 'text',
            value: value,
            placeholder: t('import.pathPlaceholder'),
            onChange: function (event) {
              setValue(event.target.value)
              if (localError !== '') setLocalError('')
            }
          })),
        localError !== '' ? el('p', { className: 'eh-form-error', role: 'alert' }, localError) : null,
        el('div', { className: 'eh-form-actions' },
          el('button', {
            className: 'eh-btn', type: 'button',
            disabled: busyKey !== '',
            onClick: submit
          },
            working ? el('span', { className: 'eh-spin', 'aria-hidden': 'true' }) : null,
            working ? t('import.working') : t('import.pathButton'))),
        resultView)
    }

    // ── 专家包（导出 / 导入）──────────────────────────────────────────────

    function PackBox (props) {
      var t = props.t
      var busyKey = props.busyKey !== undefined ? props.busyKey : ''
      var globalCount = typeof props.globalCount === 'number' ? props.globalCount : 0
      var projectCount = typeof props.projectCount === 'number' ? props.projectCount : 0
      var hasProject = props.hasProject === true
      var exporting = busyKey.indexOf('export:') === 0
      var importing = busyKey === 'import-pack'

      var fileState = React.useState(null)
      var file = fileState[0]
      var setFile = fileState[1]
      var targetState = React.useState('global')
      var target = targetState[0]
      var setTarget = targetState[1]

      function pick (event) {
        var chosen = event.target.files !== null && event.target.files !== undefined ? event.target.files[0] : null
        setFile(chosen !== undefined && chosen !== null ? chosen : null)
        // Allow re-selecting the same file later.
        event.target.value = ''
      }

      function submitImport () {
        if (busyKey !== '') return
        if (file === null || file === undefined) {
          props.onEmptyFile()
          return
        }
        props.onImport(file, target === 'project' ? 'project' : 'global')
      }

      var exportButtons = []
      exportButtons.push(el('button', {
        key: 'export-all',
        className: 'eh-btn', type: 'button',
        disabled: busyKey !== '' || globalCount === 0,
        onClick: function () { props.onExport('global') }
      }, exporting ? el('span', { className: 'eh-spin', 'aria-hidden': 'true' }) : null,
        exporting ? t('pack.exporting') : t('pack.exportAll', { n: globalCount })))
      if (hasProject) {
        exportButtons.push(el('button', {
          key: 'export-project',
          className: 'eh-btn', type: 'button',
          disabled: busyKey !== '' || projectCount === 0,
          onClick: function () { props.onExport('project') }
        }, exporting ? el('span', { className: 'eh-spin', 'aria-hidden': 'true' }) : null,
          exporting ? t('pack.exporting') : t('pack.exportProject', { n: projectCount })))
      }

      return el('div', { className: 'eh-panel-card' },
        el('h3', { className: 'eh-card-title' }, t('pack.title')),
        el('p', { className: 'eh-hint' }, t('pack.subtitle')),
        el('div', { className: 'eh-field' },
          el('span', { className: 'eh-field-label' }, t('pack.exportLabel')),
          el('div', { className: 'eh-form-actions' }, exportButtons)),
        el('div', { className: 'eh-field' },
          el('span', { className: 'eh-field-label' }, t('pack.importTarget')),
          el('select', {
            className: 'eh-input',
            value: target,
            'aria-label': t('pack.importTarget'),
            disabled: busyKey !== '' || !hasProject,
            onChange: function (event) { setTarget(event.target.value === 'project' ? 'project' : 'global') }
          },
            el('option', { key: 'global', value: 'global' }, t('library.global')),
            el('option', { key: 'project', value: 'project' }, t('library.project')))),
        el('div', { className: 'eh-field' },
          el('label', { className: 'eh-label', htmlFor: 'eh-pack-file' }, t('pack.importLabel')),
          el('input', {
            id: 'eh-pack-file',
            className: 'eh-input',
            type: 'file',
            accept: '.zip,.tar.gz,.tgz,.md,application/zip',
            disabled: busyKey !== '',
            onChange: pick
          }),
          el('p', { className: 'eh-hint' }, t('pack.importHint'))),
        el('div', { className: 'eh-form-actions' },
          el('button', {
            className: 'eh-btn', type: 'button', 'data-variant': 'primary',
            disabled: busyKey !== '',
            onClick: submitImport
          },
            importing ? el('span', { className: 'eh-spin', 'aria-hidden': 'true' }) : null,
            importing ? t('pack.importing') : t('pack.importButton'))))
    }

    // ── 专家包工具条（已安装页顶部，导出/导入一眼可见）────────────────────

    function PackBar (props) {
      var t = props.t
      var busyKey = props.busyKey !== undefined ? props.busyKey : ''
      var globalCount = typeof props.globalCount === 'number' ? props.globalCount : 0
      var projectCount = typeof props.projectCount === 'number' ? props.projectCount : 0
      var hasProject = props.hasProject === true
      var target = props.target === 'project' ? 'project' : 'global'
      var exportingGlobal = busyKey === 'export:global:all'
      var exportingProject = busyKey === 'export:project:all'
      var importing = busyKey === 'import-pack'

      function pick (event) {
        var chosen = event.target.files !== null && event.target.files !== undefined ? event.target.files[0] : null
        // Allow re-selecting the same file later.
        event.target.value = ''
        if (chosen === null || chosen === undefined) {
          props.onEmptyFile()
          return
        }
        props.onImport(chosen, target)
      }

      var nodes = []
      nodes.push(el('button', {
        key: 'export-all',
        className: 'eh-btn eh-btn-sm', type: 'button',
        title: t('pack.cardHint'),
        disabled: busyKey !== '' || globalCount === 0,
        onClick: function () { props.onExport('global') }
      }, exportingGlobal ? el('span', { className: 'eh-spin', 'aria-hidden': 'true' }) : null,
        exportingGlobal ? t('pack.exporting') : t('pack.exportAll', { n: globalCount })))
      if (hasProject) {
        nodes.push(el('button', {
          key: 'export-project',
          className: 'eh-btn eh-btn-sm', type: 'button',
          title: t('pack.cardHint'),
          disabled: busyKey !== '' || projectCount === 0,
          onClick: function () { props.onExport('project') }
        }, exportingProject ? el('span', { className: 'eh-spin', 'aria-hidden': 'true' }) : null,
          exportingProject ? t('pack.exporting') : t('pack.exportProject', { n: projectCount })))
      }
      nodes.push(el('label', {
        key: 'import',
        className: 'eh-btn eh-btn-sm eh-filebtn',
        title: t('pack.importHint'),
        'data-busy': busyKey !== '' ? 'true' : undefined
      },
        importing ? el('span', { className: 'eh-spin', 'aria-hidden': 'true' }) : null,
        importing ? t('pack.importing') : t(target === 'project' ? 'pack.importProject' : 'pack.importGlobal'),
        el('input', {
          className: 'eh-filebtn-input',
          type: 'file',
          accept: '.zip,.tar.gz,.tgz,.md,application/zip',
          disabled: busyKey !== '',
          onChange: pick
        })))

      return el('div', { className: 'eh-toolbar eh-pack-bar', role: 'group', 'aria-label': t('pack.title') },
        el('span', { className: 'eh-pack-bar-label' }, t('pack.title')),
        nodes)
    }

    // ── 来源目录条（市场页）───────────────────────────────────────────────

    function SourceBar (props) {
      var t = props.t
      var config = props.config !== null && props.config !== undefined ? props.config : {}
      var path = strOf(config.sourcePath)
      var exists = config.sourceExists !== false
      return el('div', { className: 'eh-source' },
        el('span', { className: 'eh-source-label' }, t('market.sourceLabel')),
        el('span', {
          className: 'eh-source-state',
          'data-ok': exists ? 'true' : 'false',
          'aria-hidden': 'true'
        }, exists ? '●' : '▲'),
        el('code', { className: 'eh-source-path', title: path }, path !== '' ? path : '—'),
        el('button', {
          className: 'eh-btn eh-btn-sm', type: 'button',
          disabled: props.busy === true,
          'aria-busy': props.refreshing === true ? 'true' : undefined,
          onClick: props.onRefresh
        },
          props.refreshing === true ? el('span', { className: 'eh-spin', 'aria-hidden': 'true' }) : null,
          props.refreshing === true ? t('page.refreshing') : t('page.refresh')))
    }

    // ── 设置页（settings.section）─────────────────────────────────────────

    function ExpertCenterPage (props) {
      var t = props.t
      var bus = props.bus
      var sessionId = strOf(props.sessionId)

      var dataState = React.useState(null)
      var data = dataState[0]
      var setData = dataState[1]
      var errorState = React.useState('')
      var error = errorState[0]
      var setError = errorState[1]
      var noticeState = React.useState(null)
      var notice = noticeState[0]
      var setNotice = noticeState[1]
      var busyState = React.useState('')
      var busy = busyState[0]
      var setBusy = busyState[1]
      var tabState = React.useState('installed')
      var tab = tabState[0]
      var setTab = tabState[1]
      var scopeFilterState = React.useState('all')
      var scopeFilter = scopeFilterState[0]
      var setScopeFilter = scopeFilterState[1]
      var queryState = React.useState('')
      var query = queryState[0]
      var setQuery = queryState[1]
      var categoryState = React.useState('all')
      var category = categoryState[0]
      var setCategory = categoryState[1]
      var sortState = React.useState('order')
      var sort = sortState[0]
      var setSort = sortState[1]
      var detailState = React.useState(null)
      var detail = detailState[0]
      var setDetail = detailState[1]
      var editState = React.useState(null)
      var edit = editState[0]
      var setEdit = editState[1]
      var confirmState = React.useState('')
      var confirmKey = confirmState[0]
      var setConfirmKey = confirmState[1]
      var trashState = React.useState(null)
      var trash = trashState[0]
      var setTrash = trashState[1]
      var trashBusyState = React.useState('')
      var trashBusy = trashBusyState[0]
      var setTrashBusy = trashBusyState[1]
      var trashConfirmState = React.useState('')
      var trashConfirm = trashConfirmState[0]
      var setTrashConfirm = trashConfirmState[1]
      var workspacesState = React.useState([])
      var workspaces = workspacesState[0]
      var setWorkspaces = workspacesState[1]
      var selectedWorkspaceState = React.useState('')
      var selectedWorkspace = selectedWorkspaceState[0]
      var setSelectedWorkspace = selectedWorkspaceState[1]
      var stateRequest = React.useRef(0)
      var stateScope = JSON.stringify([sessionId, selectedWorkspace])
      var activeStateScope = React.useRef(stateScope)
      activeStateScope.current = stateScope

      function pull () {
        if (activeStateScope.current !== stateScope) return Promise.resolve(undefined)
        var request = ++stateRequest.current
        return fetchState(sessionId, selectedWorkspace).then(function (payload) {
          if (activeStateScope.current !== stateScope || request !== stateRequest.current) return undefined
          setData(Object.assign({}, payload, { stateScope: stateScope }))
          setError('')
          return payload
        }, function (err) {
          if (activeStateScope.current !== stateScope || request !== stateRequest.current) return undefined
          setError(errorOf(err))
          return undefined
        })
      }

      function loadWorkspaces () {
        return api(API_BASE + '/workspaces?sessionId=' + encodeURIComponent(sessionId)).then(function (payload) {
          var items = arrOf(payload !== null && payload !== undefined ? payload.items : null)
          setWorkspaces(items)
          var currentRoot = strOf(payload !== null && payload !== undefined ? payload.currentRoot : '')
          setSelectedWorkspace(function (previous) {
            if (previous !== '' && items.some(function (item) { return strOf(item.path) === previous && item.available !== false })) return previous
            var matching = items.filter(function (item) {
              return item.available !== false && (strOf(item.path) === currentRoot || strOf(item.projectRoot) === currentRoot)
            })
            if (matching.length > 0) return strOf(matching[0].path)
            var available = items.filter(function (item) { return item.available !== false })
            return available.length > 0 ? strOf(available[0].path) : ''
          })
          return items
        }, function () {
          setWorkspaces([])
          return []
        })
      }

      function loadTrash () {
        var globalReq = api(API_BASE + '/trash').then(function (payload) {
          return arrOf(payload !== null && payload !== undefined ? payload.items : null).map(function (item) {
            return Object.assign({}, item, { library: 'global' })
          })
        }, function () { return [] })
        var projectReq = selectedWorkspace === ''
          ? Promise.resolve([])
          : api(API_BASE + '/trash?library=project&sessionId=' + encodeURIComponent(sessionId) +
            '&workspace=' + encodeURIComponent(selectedWorkspace))
            .then(function (payload) {
              return arrOf(payload !== null && payload !== undefined ? payload.items : null).map(function (item) {
                return Object.assign({}, item, { library: 'project', workspace: selectedWorkspace })
              })
            }, function () { return [] })
        return Promise.all([globalReq, projectReq]).then(function (lists) {
          setTrash(lists[0].concat(lists[1]))
          return lists
        })
      }

      React.useEffect(function () {
        void loadWorkspaces()
      }, [sessionId])

      React.useEffect(function () { pull(); loadTrash() }, [sessionId, selectedWorkspace])

      React.useEffect(function () {
        if (bus === null || bus === undefined || typeof bus.subscribe !== 'function') return undefined
        return bus.subscribe(function () { pull() })
      }, [bus, sessionId, selectedWorkspace])

      React.useEffect(function () {
        if (typeof document === 'undefined' || document === null) return undefined
        var onVisibility = function () { if (!document.hidden) pull() }
        document.addEventListener('visibilitychange', onVisibility)
        return function () { document.removeEventListener('visibilitychange', onVisibility) }
      }, [sessionId, selectedWorkspace])

      React.useEffect(function () {
        if (notice === null || notice.kind !== 'ok') return undefined
        var timer = setTimeout(function () { setNotice(null) }, 5000)
        return function () { clearTimeout(timer) }
      }, [notice])

      React.useEffect(function () {
        if (confirmKey === '') return undefined
        var timer = setTimeout(function () { setConfirmKey('') }, 4000)
        return function () { clearTimeout(timer) }
      }, [confirmKey])

      React.useEffect(function () {
        if (trashConfirm === '') return undefined
        var timer = setTimeout(function () { setTrashConfirm('') }, 4000)
        return function () { clearTimeout(timer) }
      }, [trashConfirm])

      var config = data !== null && data.config !== null && typeof data.config === 'object' ? data.config : {}
      var installedGlobal = cardsOf(data, 'installed')
      var installedProject = data !== null && data.stateScope === stateScope ? cardsOf(data, 'project') : []
      for (var gi = 0; gi < installedGlobal.length; gi++) installedGlobal[gi].library = 'global'
      for (var pi = 0; pi < installedProject.length; pi++) installedProject[pi].library = 'project'
      var installed = installedGlobal.concat(installedProject)
      var available = cardsOf(data, 'available')
      var warnings = data !== null && Array.isArray(data.warnings) ? data.warnings : []
      var counts = data !== null && data.counts !== null && typeof data.counts === 'object' ? data.counts : {}
      var loading = data === null && error === ''
      var laneBusy = busy !== ''

      var installedCategories = categoriesOf(installed, t)
      var marketCategories = categoriesOf(available, t)
      var filteredInstalled = filterCards(installed, query, category, sort).filter(function (card) {
        return scopeFilter === 'all' || strOf(card.library) === scopeFilter
      })
      var filteredAvailable = filterCards(available, query, category, sort)

      var importable = []
      var updatableCards = []
      for (var ai = 0; ai < available.length; ai++) {
        var candidate = available[ai]
        if (isBroken(candidate)) continue
        if (candidate.installed !== true) importable.push(candidate)
        if (candidate.updatable === true) updatableCards.push(candidate)
      }

      var headInstalled = installed.length
      var headAvailable = typeof counts.available === 'number' ? counts.available : available.length
      var headUpdatable = typeof counts.updatable === 'number' ? counts.updatable : updatableCards.length
      var filterActive = strOf(query) !== '' || category !== 'all'

      function switchTab (id) {
        setTab(id)
        setQuery('')
        setCategory('all')
        setNotice(null)
      }

      function clearFilters () {
        setQuery('')
        setCategory('all')
      }

      function failNotice (key, err) {
        setNotice({ kind: 'error', text: t(key, { message: errorOf(err) }) })
      }

      function refresh () {
        if (laneBusy) return
        setBusy('refresh')
        setNotice(null)
        postJson(API_BASE + '/refresh', {}).then(function () {
          setNotice({ kind: 'ok', text: t('market.refreshed') })
          return pull()
        }, function (err) {
          failNotice('installed.actionFailed', err)
        }).then(function () { setBusy('') })
      }

      /** 导出一个或多个已安装专家为 zip（浏览器直接存盘）。 */
      function exportPack (ids, library, label) {
        if (laneBusy) return
        var scope = library === 'project' ? 'project' : 'global'
        if (scope === 'project' && selectedWorkspace === '') {
          setNotice({ kind: 'error', text: t('pack.noWorkspace') })
          return
        }
        setBusy('export:' + scope + (ids.length > 0 ? ':single' : ':all'))
        setNotice(null)
        var url = exportUrl(ids, scope, sessionId, scope === 'project' ? selectedWorkspace : '')
        fetch(url, { credentials: 'same-origin', cache: 'no-store' }).then(function (response) {
          if (!response.ok) {
            return response.json().catch(function () { return {} }).then(function (body) {
              throw new Error(errorMessageOf(body, response.status))
            })
          }
          var filename = packFileNameOf(response, '')
          var exported = Number(response.headers.get('x-expert-hub-experts') ?? 0)
          var skipped = Number(response.headers.get('x-expert-hub-skipped') ?? 0)
          return response.blob().then(function (blob) {
            saveBlob(blob, filename)
            return { filename: filename, exported: isFinite(exported) ? exported : 0, skipped: isFinite(skipped) ? skipped : 0 }
          })
        }).then(function (result) {
          var text = strOf(label) !== ''
            ? t('pack.exportOne', { name: strOf(label) })
            : t('pack.exported', { n: result.exported, name: result.filename })
          if (strOf(label) === '' && result.skipped > 0) text += ' ' + t('pack.exportSkipped', { n: result.skipped })
          setNotice({ kind: 'ok', text: text })
        }, function (err) {
          failNotice('pack.exportFailed', err)
        }).then(function () { setBusy('') })
      }

      /** 把选中的专家包交给 host 解压并装入专家库。 */
      function importPack (file, target) {
        if (laneBusy) return
        if (file.size > 48 * 1024 * 1024) {
          setNotice({ kind: 'error', text: t('pack.importTooLarge') })
          return
        }
        var scope = target === 'project' ? 'project' : 'global'
        if (scope === 'project' && selectedWorkspace === '') {
          setNotice({ kind: 'error', text: t('pack.noWorkspace') })
          return
        }
        setBusy('import-pack')
        setNotice(null)
        var filename = strOf(file.name) !== '' ? strOf(file.name) : 'experts.zip'
        readFileBase64(file).then(function (data) {
          return postJson(API_BASE + '/import-pack', {
            filename: filename,
            data: data,
            library: scope,
            sessionId: sessionId,
            workspace: scope === 'project' ? selectedWorkspace : ''
          })
        }).then(function (result) {
          var imported = arrOf(result !== null && result !== undefined ? result.imported : null)
          var failed = arrOf(result !== null && result !== undefined ? result.failed : null)
          var skipped = arrOf(result !== null && result !== undefined ? result.skipped : null)
          var warnings = arrOf(result !== null && result !== undefined ? result.warnings : null)
          var suffix = skipped.length > 0 ? ' ' + t('pack.importSkipped', { n: skipped.length }) : ''
          if (warnings.length > 0) suffix += ' ' + warnings.slice(0, 3).join('；')
          if (failed.length > 0) {
            var detail = []
            for (var fi = 0; fi < failed.length && fi < 3; fi++) {
              var entry = failed[fi] !== null && failed[fi] !== undefined ? failed[fi] : {}
              detail.push(strOf(entry.id) + '：' + strOf(entry.error))
            }
            setNotice({
              kind: 'error',
              text: t('pack.importPartial', { done: imported.length, failed: failed.length, message: detail.join('；') }) + suffix
            })
          } else {
            setNotice({
              kind: 'ok',
              text: t('pack.importDone', { n: imported.length }) + suffix
            })
          }
          return pull()
        }, function (err) {
          failNotice('pack.importFailed', err)
        }).then(function () { setBusy('') })
      }

      function importOne (card, isUpdate) {
        if (laneBusy || isBroken(card)) return
        var id = strOf(card.id)
        if (id === '') return
        setBusy('import:' + id)
        setNotice(null)
        postJson(API_BASE + '/import', { ids: [id] }).then(function (result) {
          var failed = arrOf(result !== null && result !== undefined ? result.failed : null)
          if (failed.length > 0) {
            var reason = strOf(failed[0] !== null && failed[0] !== undefined ? failed[0].error : '')
            failNotice('market.importFailed', new Error(reason !== '' ? reason : 'failed'))
          } else {
            setNotice({
              kind: 'ok',
              text: t(isUpdate ? 'installed.updateOneDone' : 'installed.importOneDone', { name: nameOf(card) })
            })
          }
          return pull()
        }, function (err) {
          failNotice('market.importFailed', err)
        }).then(function () { setBusy('') })
      }

      function importMany (cards, isUpdate) {
        if (laneBusy) return
        var ids = []
        for (var i = 0; i < cards.length; i++) {
          var id = strOf(cards[i].id)
          if (id !== '') ids.push(id)
        }
        if (ids.length === 0) return
        setBusy(isUpdate ? 'update-all' : 'import-all')
        setNotice(null)
        postJson(API_BASE + '/import', { ids: ids }).then(function (result) {
          var imported = arrOf(result !== null && result !== undefined ? result.imported : null)
          var failed = arrOf(result !== null && result !== undefined ? result.failed : null)
          if (failed.length > 0) {
            var detailText = []
            for (var fi = 0; fi < failed.length && fi < 3; fi++) {
              var entry = failed[fi]
              detailText.push(strOf(entry !== null && entry !== undefined ? entry.id : '') + '：' +
                strOf(entry !== null && entry !== undefined ? entry.error : ''))
            }
            setNotice({
              kind: 'error',
              text: t('market.partialFailed', { done: imported.length, failed: failed.length }) +
                (detailText.length > 0 ? '（' + detailText.join('；') + '）' : '')
            })
          } else {
            setNotice({
              kind: 'ok',
              text: t(isUpdate ? 'market.updateDone' : 'market.importDone', { n: imported.length })
            })
          }
          return pull()
        }, function (err) {
          failNotice('market.importFailed', err)
        }).then(function () { setBusy('') })
      }

      function deleteCard (card) {
        if (laneBusy) return
        var id = strOf(card.id)
        if (id === '') return
        setConfirmKey('')
        setBusy('delete:' + id)
        setNotice(null)
        postJson(API_BASE + '/delete', {
          id: id,
          library: strOf(card.library) === 'project' ? 'project' : 'global',
          sessionId: sessionId,
          workspace: strOf(card.library) === 'project' ? selectedWorkspace : ''
        }).then(function () {
          setNotice({ kind: 'ok', text: t('installed.deleteDone', { name: nameOf(card) }) })
          if (detail !== null && detail.card !== null && detail.card !== undefined &&
            strOf(detail.card.id) === id) setDetail(null)
          return Promise.all([pull(), loadTrash()])
        }, function (err) {
          failNotice('installed.actionFailed', err)
        }).then(function () { setBusy('') })
      }

      function purgeEntry (item) {
        if (item === null || item === undefined) return
        if (trashBusy !== '' || laneBusy) return
        var name = strOf(item.name)
        if (name === '') return
        if (trashConfirm !== name) {
          setTrashConfirm(name)
          return
        }
        setTrashConfirm('')
        setTrashBusy(name)
        setNotice(null)
        postJson(API_BASE + '/purge-trash', {
          name: name,
          library: strOf(item.library) === 'project' ? 'project' : 'global',
          sessionId: sessionId,
          workspace: strOf(item.workspace) !== '' ? strOf(item.workspace) : (strOf(item.library) === 'project' ? selectedWorkspace : '')
        }).then(function () {
          setNotice({ kind: 'ok', text: t('trash.purged', { name: strOf(item.displayName) || name }) })
          return loadTrash()
        }, function (err) {
          failNotice('trash.purgeFailed', err)
        }).then(function () { setTrashBusy('') })
      }

      function restoreEntry (item) {
        if (item === null || item === undefined) return
        if (trashBusy !== '' || laneBusy) return
        var name = strOf(item.name)
        if (name === '') return
        setTrashBusy(name)
        setNotice(null)
        postJson(API_BASE + '/restore-trash', {
          name: name,
          library: strOf(item.library) === 'project' ? 'project' : 'global',
          sessionId: sessionId,
          workspace: strOf(item.workspace) !== '' ? strOf(item.workspace) : (strOf(item.library) === 'project' ? selectedWorkspace : '')
        }).then(function (result) {
          var restored = result !== null && result !== undefined ? result.expert : null
          setNotice({ kind: 'ok', text: t('trash.restored', { name: nameOf(restored) || strOf(item.displayName) || name }) })
          return Promise.all([pull(), loadTrash()])
        }, function (err) {
          failNotice('trash.restoreFailed', err)
        }).then(function () { setTrashBusy('') })
      }

      function useInSession (card) {
        if (sessionId === '') {
          setNotice({ kind: 'error', text: t('detail.noSession') })
          return
        }
        if (laneBusy) return
        setBusy('switch')
        setNotice(null)
        postJson(API_BASE + '/switch', {
          sessionId: sessionId,
          expertId: strOf(card.id),
          library: strOf(card.library) === 'project' ? 'project' : 'global',
          workspace: strOf(card.library) === 'project' ? selectedWorkspace : ''
        }).then(function () {
          setNotice({ kind: 'ok', text: t('detail.useDone', { name: nameOf(card) }) })
          return pull()
        }, function (err) {
          failNotice('detail.useFailed', err)
        }).then(function () { setBusy('') })
      }

      function createExpert (input) {
        setNotice(null)
        return postJson(API_BASE + '/create', input).then(function (result) {
          var card = result !== null && result !== undefined ? result.expert : null
          setNotice({ kind: 'ok', text: t('create.done', { name: nameOf(card) }) })
          return pull().then(function () { return true })
        }, function (err) {
          failNotice('create.failed', err)
          return false
        })
      }

      function migrateExpert (card, targetLibrary, targetWorkspace) {
        var fromLibrary = strOf(card.library) === 'project' ? 'project' : 'global'
        return postJson(API_BASE + '/migrate', {
          id: strOf(card.id),
          library: fromLibrary,
          workspace: fromLibrary === 'project' ? selectedWorkspace : '',
          targetLibrary: targetLibrary,
          targetWorkspace: targetLibrary === 'project' ? strOf(targetWorkspace) : '',
          sessionId: sessionId
        }).then(function () {
          setDetail(null)
          return Promise.all([pull(), loadTrash(), loadWorkspaces()])
        })
      }

      function saveEdit (card, payload) {
        setNotice(null)
        return postJson(API_BASE + '/update', {
          id: strOf(card.id),
          library: strOf(card.library) === 'project' ? 'project' : 'global',
          sessionId: sessionId,
          workspace: strOf(card.library) === 'project' ? selectedWorkspace : '',
          patch: {
            displayName: payload.displayName,
            profession: payload.profession,
            description: payload.description,
            tags: payload.tags,
            quickPrompts: payload.quickPrompts,
            quickLabels: payload.quickLabels,
            initPrompt: payload.initPrompt,
            welcomeOnce: payload.welcomeOnce,
            quickSend: payload.quickSend,
            skills: payload.skills
          },
          roleText: payload.roleText,
          avatarDataUrl: payload.avatarDataUrl
        }).then(function () {
          setNotice({ kind: 'ok', text: t('edit.done', { name: payload.displayName }) })
          bus.emit({ updated: card.id })
          setEdit(null)
          return pull().then(function () { return true })
        }, function (err) {
          failNotice('edit.failed', err)
          return false
        })
      }

      function importExternal (value) {
        if (laneBusy) return Promise.resolve(null)
        setBusy('import-path')
        setNotice(null)
        return postJson(API_BASE + '/import-path', { path: value }).then(function (result) {
          var imported = arrOf(result !== null && result !== undefined ? result.imported : null)
          var resultWarnings = arrOf(result !== null && result !== undefined ? result.warnings : null)
          setNotice({ kind: 'ok', text: t('import.done', { n: imported.length }) })
          pull()
          return { imported: imported, warnings: resultWarnings }
        }, function (err) {
          failNotice('import.failed', err)
          return null
        }).then(function (value2) {
          setBusy('')
          return value2
        })
      }

      function onCardAction (card, action, mode) {
        var library = strOf(card.library) === 'project' ? 'project' : 'global'
        var key = mode + ':' + library + ':' + strOf(card.id)
        if (action === 'detail') {
          setDetail({ scope: mode === 'market' ? 'workbuddy' : 'installed', library: library, workspace: library === 'project' ? selectedWorkspace : '', card: card })
          return
        }
        if (action === 'edit') {
          setDetail({ scope: 'installed', library: library, workspace: library === 'project' ? selectedWorkspace : '', card: card })
          return
        }
        if (action === 'delete') {
          setConfirmKey(key)
          return
        }
        if (action === 'cancel-delete') {
          setConfirmKey('')
          return
        }
        if (action === 'confirm-delete') {
          setConfirmKey('')
          deleteCard(card)
          return
        }
        if (action === 'import') {
          importOne(card, false)
          return
        }
        if (action === 'export') {
          exportPack([strOf(card.id)], library, nameOf(card))
          return
        }
        if (action === 'update') {
          importOne(card, true)
        }
      }

      function cardView (card, mode) {
        var key = mode + ':' + (strOf(card.library) === 'project' ? 'project' : 'global') + ':' + strOf(card.id)
        return el(ExpertCardView, {
          key: key,
          t: t,
          card: card,
          mode: mode,
          laneBusy: laneBusy,
          confirmDelete: confirmKey === key,
          onAction: function (actualCard, action) { onCardAction(actualCard, action, mode) }
        })
      }

      function gridView (cards, mode, emptyTitle, emptyTip, emptyActionLabel, emptyAction, noMatchTitle, noMatchTip) {
        if (loading) {
          return el('div', null,
            el('p', { className: 'eh-sr-only', role: 'status' }, t('page.loading')),
            skeletonGrid())
        }
        if (cards.length === 0) {
          var source = mode === 'installed' ? installed : available
          if (source.length === 0 && !filterActive) {
            return el(EmptyState, {
              t: t,
              face: AVATAR_GLYPH,
              title: emptyTitle,
              tip: emptyTip,
              actionLabel: emptyActionLabel,
              onAction: emptyAction
            })
          }
          return el(EmptyState, {
            t: t,
            face: el(Icon, { name: 'search', size: 22 }),
            title: noMatchTitle,
            tip: noMatchTip,
            actionLabel: t('installed.clearFilters'),
            onAction: clearFilters
          })
        }
        var items = []
        for (var i = 0; i < cards.length; i++) items.push(cardView(cards[i], mode))
        return el('ul', { className: 'eh-grid' }, items)
      }

      var trashView = null
      if (trash !== null && trash.length > 0) {
        var trashItems = []
        for (var ti2 = 0; ti2 < trash.length; ti2++) {
          var trashItem = trash[ti2] !== null && typeof trash[ti2] === 'object' ? trash[ti2] : {}
          var trashName = strOf(trashItem.name)
          var deletedAt = strOf(trashItem.deletedAt).replace('T', ' ').replace('Z', '')
          trashItems.push(el('li', { className: 'eh-trash-item', key: 'trash:' + trashName },
            el('div', { className: 'eh-trash-main' },
              el('span', { className: 'eh-trash-name' },
                strOf(trashItem.displayName) || strOf(trashItem.id) || trashName,
                ' ',
                el('span', { className: 'eh-badge' }, t(trashItem.library === 'project' ? 'library.project' : 'library.global'))),
              el('span', { className: 'eh-hint' }, t('trash.deletedAt', { time: deletedAt }))),
            el('div', { className: 'eh-trash-actions' },
              el('button', {
                className: 'eh-btn eh-btn-sm', type: 'button',
                disabled: trashBusy !== '',
                onClick: (function (item) {
                  return function () { restoreEntry(item) }
                })(trashItem)
              }, trashBusy === trashName ? t('trash.restoring') : t('trash.restore')),
              el('button', {
                className: 'eh-btn eh-btn-sm', type: 'button', 'data-variant': 'danger',
                disabled: trashBusy !== '',
                onClick: (function (item) {
                  return function () { purgeEntry(item) }
                })(trashItem)
              }, trashConfirm === trashName ? t('trash.confirmPurge') : t('trash.purge')))))
        }
        trashView = el('section', { className: 'eh-panel-card' },
          el('h3', { className: 'eh-card-title' }, t('trash.title') + '（' + trash.length + '）'),
          el('p', { className: 'eh-hint' }, t('trash.hint')),
          el('ul', { className: 'eh-trash-list' }, trashItems))
      }

      var scopeOptions = [
        { id: 'all', label: t('library.all'), count: installedGlobal.length + installedProject.length },
        { id: 'global', label: t('library.global'), count: installedGlobal.length },
        { id: 'project', label: t('library.project'), count: installedProject.length }
      ]
      var scopeNodes = []
      for (var si = 0; si < scopeOptions.length; si++) {
        scopeNodes.push(el('button', {
          key: scopeOptions[si].id,
          className: 'eh-scope-btn',
          type: 'button',
          'data-active': scopeFilter === scopeOptions[si].id ? 'true' : undefined,
          onClick: (function (id) { return function () { setScopeFilter(id) } })(scopeOptions[si].id)
        }, scopeOptions[si].label, el('span', { className: 'eh-scope-count' }, String(scopeOptions[si].count))))
      }

      var workspaceOptions = [el('option', { key: 'ws-none', value: '' }, t('library.selectWorkspace'))]
      for (var wi = 0; wi < workspaces.length; wi++) {
        var ws = workspaces[wi] !== null && typeof workspaces[wi] === 'object' ? workspaces[wi] : {}
        workspaceOptions.push(el('option', {
          key: 'ws:' + strOf(ws.id) + ':' + strOf(ws.path),
          value: strOf(ws.path),
          disabled: ws.available === false
        }, strOf(ws.title) + (ws.available === false ? '（' + t('workspace.unavailable') + '）' : '')))
      }
      var selectedWorkspaceMeta = null
      for (var wj = 0; wj < workspaces.length; wj++) {
        if (strOf(workspaces[wj].path) === selectedWorkspace) { selectedWorkspaceMeta = workspaces[wj]; break }
      }

      var workspaceBar = scopeFilter === 'project'
        ? el('div', { className: 'eh-workspace-bar' },
            el('span', { className: 'eh-workspace-label' }, t('library.workspace')),
            el('select', {
              className: 'eh-select eh-workspace-select',
              value: selectedWorkspace,
              'aria-label': t('library.workspace'),
              onChange: function (event) { setSelectedWorkspace(event.target.value) }
            }, workspaceOptions),
            selectedWorkspaceMeta !== null
              ? el('code', { className: 'eh-workspace-path' }, strOf(selectedWorkspaceMeta.projectRoot) || strOf(selectedWorkspaceMeta.path))
              : el('span', { className: 'eh-hint' }, t('library.noWorkspaces')))
        : null

      var installedPanel = el('section', {
        className: 'eh-panel',
        role: 'tabpanel',
        id: 'eh-panel-installed',
        'aria-labelledby': 'eh-tab-installed',
        hidden: tab !== 'installed' ? true : undefined
      },
        el('div', { className: 'eh-scope-filter', role: 'group', 'aria-label': t('library.filterLabel') }, scopeNodes),
        workspaceBar,
        el(PackBar, {
          t: t,
          busyKey: busy,
          globalCount: installedGlobal.length,
          projectCount: installedProject.length,
          hasProject: strOf(data !== null && data !== undefined ? data.projectRoot : '') !== '',
          target: scopeFilter === 'project' ? 'project' : 'global',
          onExport: function (library) { exportPack([], library, '') },
          onImport: importPack,
          onEmptyFile: function () { setNotice({ kind: 'error', text: t('pack.importEmpty') }) }
        }),
        el(ExpertToolbar, {
          t: t,
          query: query,
          onQuery: setQuery,
          category: category,
          onCategory: setCategory,
          categories: installedCategories,
          sort: sort,
          onSort: setSort,
          showSort: true
        }),
        filterActive
          ? el('p', { className: 'eh-matchline', role: 'status' }, t('matches', { n: filteredInstalled.length }))
          : null,
        gridView(
          filteredInstalled, 'installed',
          t('installed.emptyTitle'), t('installed.emptyTip'), t('installed.emptyAction'),
          function () { switchTab('market') },
          t('installed.noMatchTitle'), t('installed.noMatchTip')),
        trashView)

      var marketPanel = el('section', {
        className: 'eh-panel',
        role: 'tabpanel',
        id: 'eh-panel-market',
        'aria-labelledby': 'eh-tab-market',
        hidden: tab !== 'market' ? true : undefined
      },
        el('div', { className: 'eh-panel-head' },
          el('div', { className: 'eh-head-main' },
            el('h3', { className: 'eh-section-title' }, t('market.title')),
            el('p', { className: 'eh-section-sub' }, t('market.subtitle'))),
          el('div', { className: 'eh-panel-head-side' },
            el('button', {
              className: 'eh-btn eh-btn-sm', type: 'button',
              disabled: laneBusy || importable.length === 0,
              onClick: function () { importMany(importable, false) }
            }, t('market.importAll', { n: importable.length })),
            el('button', {
              className: 'eh-btn eh-btn-sm', type: 'button',
              disabled: laneBusy || updatableCards.length === 0,
              onClick: function () { importMany(updatableCards, true) }
            }, t('market.updateAll', { n: updatableCards.length })),
            laneBusy ? el('span', { className: 'eh-bulk-hint' }, t('page.busy')) : null)),
        el(SourceBar, {
          t: t,
          config: config,
          busy: laneBusy,
          refreshing: busy === 'refresh',
          onRefresh: refresh
        }),
        config.sourceExists === false
          ? el('div', { className: 'eh-notice', 'data-kind': 'error', role: 'alert' },
              el('strong', null, t('market.sourceMissing') + '：'),
              t('market.sourceMissingHint'))
          : null,
        el(ExpertToolbar, {
          t: t,
          query: query,
          onQuery: setQuery,
          category: category,
          onCategory: setCategory,
          categories: marketCategories,
          sort: sort,
          onSort: setSort,
          showSort: true
        }),
        filterActive
          ? el('p', { className: 'eh-matchline', role: 'status' }, t('matches', { n: filteredAvailable.length }))
          : null,
        gridView(
          filteredAvailable, 'market',
          t('market.emptyTitle'), t('market.emptyTip'), t('page.refresh'),
          refresh,
          t('market.noMatchTitle'), t('market.noMatchTip')))

      var createPanel = el('section', {
        className: 'eh-panel',
        role: 'tabpanel',
        id: 'eh-panel-create',
        'aria-labelledby': 'eh-tab-create',
        hidden: tab !== 'create' ? true : undefined
      },
        el('div', { className: 'eh-ai-import-wrap' },
          el(AiImportCard, { t: t }),
          el(PackBox, {
            t: t,
            busyKey: busy,
            globalCount: installedGlobal.length,
            projectCount: installedProject.length,
            hasProject: strOf(data !== null && data !== undefined ? data.projectRoot : '') !== '',
            onExport: function (library) { exportPack([], library, '') },
            onImport: importPack,
            onEmptyFile: function () { setNotice({ kind: 'error', text: t('pack.importEmpty') }) }
          })))

      var tabItems = []
      for (var ti = 0; ti < TABS.length; ti++) {
        var tabDef = TABS[ti]
        var activeTab = tab === tabDef.id
        var tabCount = tabDef.id === 'installed' ? headInstalled : (tabDef.id === 'market' ? headAvailable : -1)
        tabItems.push(el('button', {
          key: tabDef.id,
          type: 'button',
          role: 'tab',
          id: 'eh-tab-' + tabDef.id,
          'aria-selected': activeTab ? 'true' : 'false',
          'aria-controls': 'eh-panel-' + tabDef.id,
          className: 'eh-tab',
          'data-active': activeTab ? 'true' : undefined,
          onClick: (function (id) {
            return function () { switchTab(id) }
          })(tabDef.id)
        },
          el('span', null, t(tabDef.key)),
          tabCount >= 0 ? el('span', { className: 'eh-tab-count' }, String(tabCount)) : null))
      }

      // 三个面板都渲染（非活动的 hidden），切 Tab 不丢表单/导入结果状态。
      // 首次加载失败时只留错误提示 + 重试，不渲染空态误导。
      var dataFailed = data === null && error !== ''
      var panel = dataFailed
        ? null
        : el('div', { className: 'eh-panels' }, installedPanel, marketPanel, createPanel)

      return el('div', { className: 'eh-page' },
        el('header', { className: 'eh-head' },
          el('div', { className: 'eh-head-main' },
            el('h2', { className: 'eh-title' }, t('page.title')),
            el('p', { className: 'eh-subtitle' }, t('page.subtitle')),
            el('p', { className: 'eh-hint eh-ai-hint' }, t('page.aiEditHint')),
            el('div', { className: 'eh-counts' },
              el('span', { className: 'eh-count' }, t('page.countInstalled', { n: headInstalled })),
              el('span', { className: 'eh-count' }, t('page.countAvailable', { n: headAvailable })),
              headUpdatable > 0
                ? el('span', { className: 'eh-count', 'data-kind': 'update' }, t('page.countUpdatable', { n: headUpdatable }))
                : null)),
          el('div', { className: 'eh-head-side' },
            el('button', {
              className: 'eh-btn', type: 'button',
              disabled: laneBusy,
              'aria-busy': busy === 'refresh' ? 'true' : undefined,
              onClick: refresh
            },
              busy === 'refresh'
                ? el('span', { className: 'eh-spin', 'aria-hidden': 'true' })
                : el('span', { 'aria-hidden': 'true' }, '⟳'),
              busy === 'refresh' ? t('page.refreshing') : t('page.refresh')))),
        el('div', { className: 'eh-tabs', role: 'tablist', 'aria-label': t('page.title') }, tabItems),
        el(WarningsBox, { t: t, warnings: warnings }),
        notice !== null
          ? el('div', { className: 'eh-notice', 'data-kind': notice.kind, role: 'status' }, notice.text)
          : null,
        error !== ''
          ? el('div', { className: 'eh-notice', 'data-kind': 'error', role: 'alert' },
              t('page.loadFailed') + '：' + error + ' ',
              el('button', {
                className: 'eh-btn eh-btn-sm', type: 'button',
                onClick: function () { setError(''); pull() }
              }, t('page.retry')))
          : null,
        panel,
        detail !== null
          ? el(ExpertStudioDialog, {
              t: t,
              card: detail.card,
              scope: detail.scope,
              library: detail.library !== undefined ? detail.library : strOf(detail.card.library),
              workspace: strOf(detail.workspace) !== '' ? strOf(detail.workspace) : selectedWorkspace,
              sessionId: sessionId,
              workspaces: workspaces,
              onMigrate: migrateExpert,
              laneBusy: laneBusy,
              onClose: function () { setDetail(null) },
              onUse: useInSession,
              onSave: saveEdit,
              onDelete: function (card) {
                setDetail(null)
                deleteCard(card)
              },
              onImport: function (card) {
                setDetail(null)
                importOne(card, card.updatable === true)
              }
            })
          : null)
    }

    // ── 插件入口 ───────────────────────────────────────────────────────────

    function apply (ctx) {
      ctx = ctx || {}
      var locale = ctx.locale
      var t = fallbackT

      if (locale !== null && locale !== undefined &&
        typeof locale.register === 'function' && typeof locale.bind === 'function') {
        try {
          var bound = locale.bind(NS)
          if (typeof bound === 'function') {
            t = function (key, params) {
              var text = null
              try { text = bound(key, params) } catch (error) { text = null }
              if (typeof text !== 'string' || text === '' || text === key) {
                text = DICTS.zh[key] !== undefined ? DICTS.zh[key] : key
              }
              return interpolate(text, params)
            }
          }
        } catch (error) {
          t = fallbackT
        }
      }

      var bus = createStateBus()
      var slots = ctx.slots
      var styleTag = null
      var stopEvents = function () {}
      var closed = false

      function runEffect (fn) {
        if (typeof ctx.effect === 'function') return ctx.effect(fn)
        return fn()
      }

      if (slots === undefined || slots === null ||
        typeof slots.inject !== 'function' || typeof slots.register !== 'function') {
        if (ctx.logger !== null && ctx.logger !== undefined && typeof ctx.logger.warn === 'function') {
          ctx.logger.warn(NS + ': slots service unavailable; expert hub not registered')
        }
        return function cleanupStyles () { removeStyle(styleTag) }
      }

      // 字典注册（locale 服务存在时）；apply 的清理交给 ctx.effect。
      runEffect(function () {
        if (locale === null || locale === undefined || typeof locale.register !== 'function') return undefined
        return locale.register(NS, DICTS)
      })

      // 设置 → 专家中心（全屏页面）。
      runEffect(function () {
        return slots.inject('settings.section', function () {
          return slots.register({
            name: 'settings.section',
            id: 'expert-hub',
            order: 44,
            label: function () { return t('page.label') },
            locale: NS
          }, function (props) {
            props = props || {}
            return el(ExpertCenterPage, {
              t: t,
              bus: bus,
              sessionId: sessionIdOf(props)
            })
          })
        })
      })

      // 会话输入框左侧的专家胶囊（自管 popover，不占用 overlay 座位）。
      runEffect(function () {
        return slots.inject('conversation.input.left', function () {
          return slots.register({
            name: 'conversation.input.left',
            id: 'expert-hub',
            order: 40,
            locale: NS
          }, function (props) {
            props = props || {}
            return el(ExpertCapsule, {
              t: t,
              bus: bus,
              sessionId: sessionIdOf(props)
            })
          })
        })
      })

      runEffect(function () {
        return slots.inject('conversation.input.dock', function () {
          return slots.register({ name: 'conversation.input.dock', id: 'expert-hub-welcome', order: 90 }, function (props) {
            var id = sessionIdOf(props)
            var input = props.useInput ? props.useInput(function (state) { return state }) : props.input
            return id && input && props.inputActions ? el(WelcomeDock, { key: id, id: id, bus: bus,
              input: input, actions: props.inputActions }) : null
          })
        })
      })

      // 状态事件流由各座位共享。
      stopEvents = startStateEvents(bus)
      runEffect(function () { return stopEvents })

      styleTag = ensureStyle()

      return function cleanup () {
        if (closed) return
        closed = true
        try { stopEvents() } catch (error) { /* ignore */ }
        removeStyle(styleTag)
        styleTag = null
      }
    }

    // 插件导出：name 必须等于包名；inject 为数组形式（客户端插件运行时）。
    module.exports = { name: NS, inject: ['slots', 'locale'], apply: apply }

    // loader 会忽略未知键；下面这些给离线自检 / 未来的 smoke 脚本使用。
    module.exports.DICTS = DICTS
    module.exports.CSS = CSS
    module.exports.ensureStyle = ensureStyle
    module.exports.removeStyle = removeStyle
    module.exports.stateUrl = stateUrl
    module.exports.detailUrl = detailUrl
    module.exports.sortCards = sortCards
    module.exports.filterCards = filterCards
    module.exports.categoriesOf = categoriesOf
    module.exports.sessionIdOf = sessionIdOf
    module.exports.nameOf = nameOf
    module.exports.slugifyInput = slugifyInput
    module.exports.parseTags = parseTags
    module.exports.parseLines = parseLines
    module.exports.ExpertCapsule = ExpertCapsule
    module.exports.ExpertCenterPage = ExpertCenterPage
    return module.exports
  }
})
