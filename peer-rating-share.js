// A private manager preview. The group draft uses approved peers' averages only.
window.LeaguePeerRatingShare = (() => {
  'use strict';
  const h = (...args) => window.React.createElement(...args);
  const shareBase = 'https://api.whatsapp.com/send/?text=';
  const heading = '⚽ *ירכא ליג · טבלת הדירוגים*\nממוצע מתוך 5 לפי דירוגי השחקנים בלבד';

  function previewRow(row) {
    // One printable line per player. Keep each row even when two names match.
    const name = typeof row?.full_name === 'string' &&
      row.full_name.replace(/[\u0000-\u001f\u007f\u2028-\u202e\u2066-\u2069*~_\x60]/g, ' ').replace(/\s+/g,' ').trim();
    const count = row?.peer_count;
    const score = Number(row?.peer_average);
    if (!name || !Number.isInteger(count) || count < 0 ||
        (count === 0 ? row.peer_average !== null : !(score >= 1 && score <= 5))) {
      throw Error('Invalid peer rating');
    }
    return { name, average: count ? score.toFixed(2) : null };
  }

  function draft(rows) {
    const lines = rows.map(({name, average}, i) => (i + 1) + '. ' + name + ' · ' + (average || 'טרם דורג'));
    const text = heading + '\n\n' + lines.join('\n');
    // Reserve room for the heading and part numbers. Encoded Hebrew can be several
    // times longer than the visible text. Copy always keeps the complete table.
    const parts = [''];
    for (const line of lines) {
      const current = parts.at(-1);
      const next = current ? current + '\n' + line : line;
      if (current && encodeURIComponent(next).length > 7200) parts.push(line);
      else parts[parts.length - 1] = next;
    }
    const links = parts.map((part, i) => {
      const suffix = parts.length > 1 ? ' · חלק ' + (i + 1) + ' מתוך ' + parts.length : '';
      return { href: shareBase + encodeURIComponent(heading + suffix + '\n\n' + part), suffix };
    });
    return { text, links };
  }

  function Report({ rows, refresh }) {
    const [feedback,setFeedback] = window.React.useState('');
    const { text, links } = window.React.useMemo(() => draft(rows), [rows]);
    const rated = rows.filter(r => r.average).length;
    async function copy() {
      try {
        await navigator.clipboard.writeText(text);
        setFeedback('copied');
      } catch {
        setFeedback('manual');
      }
    }
    return h('div', { className:'yfps-report' },
      h('div', { className:'yfps-summary' },
        h('strong', null, 'קיבלו דירוג · ', rated, ' מתוך ', rows.length),
        h('button', { type:'button', onClick:refresh }, 'רענון')),
      h('div', { className:'yfps-scroll', role:'region', 'aria-label':'תצוגה מקדימה של הטבלה', tabIndex:0 },
        h('table', { 'aria-label':'ממוצעים לפי דירוגי השחקנים בלבד' },
          h('thead',null,h('tr',null,
            h('th',{ scope:'col', 'aria-label':'מספר' },'#'),
            h('th',{ scope:'col' },'שחקן'),
            h('th',{ scope:'col' },'ממוצע מתוך 5'))),
          h('tbody',null,rows.map((row,i)=>h('tr',{ key:i },
            h('td',null,i+1),
            h('th',{ scope:'row' },h('bdi',null,row.name)),
            h('td',null,row.average ? h('bdi',{ dir:'ltr' },row.average,' ★') : 'טרם דורג')))))),
      h('p',null,'ההודעה כוללת שמות וממוצעים בלבד. בחרו את הקבוצה בוואטסאפ ואשרו את השליחה.'),
      links.length > 1 && h('p',null,'הטבלה ארוכה. אפשר לשלוח אותה בחלקים או להעתיק את כולה.'),
      h('div', { className:'yfps-actions' },
        links.map(({href,suffix},i)=>h('a',{ key:i, href, target:'_blank',rel:'noopener noreferrer' },
          'שיתוף בוואטסאפ' + suffix)),
        h('button', { type:'button', onClick:copy }, 'העתקת הטבלה')),
      feedback==='copied' && h('p',{role:'status'},'הטבלה הועתקה'),
      feedback==='manual' && h('label',null,'העתיקו את ההודעה מכאן',
        h('textarea',{value:text,readOnly:true,rows:5,autoFocus:true,onFocus:e=>e.target.select()})));
  }

  function Preview({ db }) {
    const [attempt,retry] = window.React.useReducer(n=>n+1,0);
    const [result,setResult] = window.React.useState(null);
    window.React.useEffect(()=>{
      let live = true;
      const timer = setTimeout(()=>{
        live = false;
        setResult({attempt,error:true});
      },15000);
      async function load() {
        try {
          const {data,error} = await db.rpc('admin_peer_rating_table');
          if (error || !Array.isArray(data)) throw Error('Peer table unavailable');
          if (live) setResult({attempt,rows:data.map(previewRow)});
        } catch {
          if (live) setResult({attempt,error:true});
        } finally { clearTimeout(timer); }
      }
      load();
      return ()=>{ live=false; clearTimeout(timer); };
    },[db,attempt]);
    if (result?.attempt !== attempt) return h('p',{className:'yfps-state',role:'status'},'טוען את הדירוגים…');
    if (result.error || !result.rows.length) return h('div',{className:'yfps-state',role:result.error?'alert':'status'},
      result.error?'לא הצלחנו לטעון את הטבלה.':'אין כרגע שחקנים מאושרים.',
      h('button',{type:'button',onClick:retry},result.error?'ניסיון נוסף':'רענון'));
    return h(Report,{rows:result.rows,refresh:retry});
  }

  return function LeaguePeerRatingShare({ db }) {
    const [open,setOpen] = window.React.useState(false);
    const id = window.React.useId();
    return h('section',{className:'yfps',dir:'rtl'},
      h('button',{type:'button',className:'yfps-toggle','aria-expanded':open,'aria-controls':id,onClick:()=>setOpen(!open)},
        h('svg',{width:22,height:22,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round','aria-hidden':true},
          h('circle',{cx:6,cy:12,r:3}),h('circle',{cx:18,cy:5,r:3}),h('circle',{cx:18,cy:19,r:3}),
          h('path',{d:'M8.6 10.5 15.4 6.5M8.6 13.5 15.4 17.5'})),
        h('span',null,h('strong',null,'טבלת דירוגים לשיתוף בוואטסאפ'),
          h('small',null,'ממוצעי השחקנים בלבד, ללא דירוג המנהל')),
        h('span',{className:'yfps-chevron','aria-hidden':true})),
      h('div',{id,hidden:!open},open && h(Preview,{db})));
  };
})();
