// The CSS that goes with the text markup of text.js. It is a string so that it can be put in
// the page, in the show window and inside an exported picture alike.
export const TEXT_CSS = `
.sl-body{box-sizing:border-box;display:flex;flex-direction:column;margin:0;overflow:visible;white-space:pre-wrap;overflow-wrap:break-word;word-break:normal;
  font-kerning:normal;font-synthesis:weight style;text-rendering:geometricPrecision;-webkit-font-smoothing:antialiased;color:#000;line-height:1.2;tab-size:96px;
  font-family:"Arimo",sans-serif;font-size:24px;text-align:left;cursor:inherit;user-select:none;-webkit-user-select:none}
.sl-a-t{justify-content:flex-start}.sl-a-ctr{justify-content:center}.sl-a-b{justify-content:flex-end}
.sl-flow{flex:none;min-width:0;outline:none}
.sl-ctr .sl-flow{align-self:center}
.sl-nowrap{white-space:pre}
.sl-nowrap .sl-flow{width:max-content}
.sl-n-c .sl-flow{align-self:center}.sl-n-r .sl-flow{align-self:flex-end}
.sl-p{margin:0;padding:0;text-indent:0}
.sl-p[data-bu]::before{content:attr(data-bu);display:inline-block;box-sizing:border-box;min-width:var(--bw,0px);padding-right:.25em;text-indent:0;color:var(--bc,currentColor);font-family:var(--bf,inherit);font-size:var(--bs,100%);
  font-weight:400;font-style:normal;text-decoration:none;text-transform:none;letter-spacing:0;white-space:pre;text-align:left;background:none}
.sl-p span[data-link]{cursor:inherit}
.sl-table{border-collapse:collapse;border-spacing:0;table-layout:fixed;margin:0;padding:0;font-size:24px}
.sl-table td{padding:0;margin:0;overflow:visible;border:0 none}
`;
let installed = new WeakSet();
/** Put the text CSS into a document once. */
export function installTextCss(doc) {
  if (installed.has(doc)) return;
  installed.add(doc);
  const style = doc.createElement('style');
  style.textContent = TEXT_CSS;
  doc.head.appendChild(style);
}
