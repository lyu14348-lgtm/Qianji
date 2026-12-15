// Page, rail, panel, input, selection, text, secondary text, link.
export function themePalette(key:string, dark:boolean):string[] {
  if (key === 'apricot') return dark ? ['#241c18','#37261b','#30231c','#443125','#633d21','#fff2df','#d8bca6','#ffb679'] : ['#faedda','#eed4b2','#fff6e7','#fffbf4','#f9d3ac','#432d20','#795c47','#ad501b'];
  if (key === 'grove') return dark ? ['#10251f','#143128','#1a3028','#243f34','#235842','#ecfaf1','#a7cdb6','#7fe1b5'] : ['#e0eee1','#c3dec9','#eff8ee','#f9fff6','#bde4cd','#17372a','#496852','#137862'];
  if (key === 'wisteria') return dark ? ['#211b32','#302448','#2b2240','#40325a','#553c7e','#f6f0ff','#c9b7df','#cfadff'] : ['#ece5fa','#d8c9f4','#f6f1ff','#fdfaff','#ddcdfb','#33274b','#675581','#7950be'];
  if (key === 'bay') return dark ? ['#0a202e','#0f3345','#132e3c','#1c4353','#15566b','#e8f9ff','#a3cbd6','#72d9e5'] : ['#daeff2','#b5dce3','#ebf8fa','#f7feff','#ade3e6','#143543','#446877','#007582'];
  if (key === 'peony') return dark ? ['#291a26','#402333','#372432','#4b3040','#6c3351','#fff1f6','#dfb3c6','#ffabca'] : ['#fae6ec','#efcad8','#fff2f5','#fffbfc','#f5ccdd','#472435','#79536a','#b13f6d'];
  return dark ? ['#111925','#192537','#1c293b','#293950','#284772','#edf2fb','#aebfd5','#93bcff'] : ['#e9f1ff','#d3e5fd','#f6faff','#ffffff','#d6e8ff','#192637','#536982','#1864d6'];
}
