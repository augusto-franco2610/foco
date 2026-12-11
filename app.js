/* Foco — app pessoal de rotina do corretor/coordenador.
   Firebase Auth (Google) + Firestore + Google Agenda (Calendar API v3). */
(function(){
'use strict';
const CFG = window.FOCO_CONFIG;
const TZ = CFG.timeZone || 'America/Sao_Paulo';
const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
// Só os arquivos que o próprio Foco cria no Drive (a planilha de clientes). Não dá acesso a mais nada do Drive.
const SCOPE_PLAN = 'https://www.googleapis.com/auth/drive.file';

/* ================= utilidades ================= */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-5);
/* ---------- higiene do que vem de OUTRAS pessoas (compartilhados, atendimentos, diretório) ----------
   Nada que outro usuário grava entra na tela sem passar por aqui: só fica o formato esperado. */
const txt = (v, max) => typeof v === 'string' ? v.slice(0, max) : (typeof v === 'number' && isFinite(v) ? String(v).slice(0, max) : '');
const RE_ID = /^[A-Za-z0-9_-]{1,40}$/;                                        // ids de documento e de usuário
const RE_DATA_HORA = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?Z?)?)?$/;  // AAAA-MM-DD[THH:MM[:SS[.mmm][Z]]]
const dataOk = v => typeof v === 'string' && RE_DATA_HORA.test(v) ? v : '';
function limparCliente(x){
  x = x && typeof x === 'object' && !Array.isArray(x) ? x : {};
  const etapa = x.etapa === 'Visita' ? 'Visita agendada' : x.etapa;
  const valor = typeof x.valor === 'number' ? x.valor : (typeof x.valor === 'string' && /^\d+(\.\d+)?$/.test(x.valor) ? +x.valor : 0);
  const o = {
    nome: txt(x.nome, 120), fone: txt(x.fone, 40).replace(/[^\d+()\- ]/g, ''),
    produtoId: txt(x.produtoId, 60), produtoNome: txt(x.produtoNome, 120), corretorNome: txt(x.corretorNome, 80), gerente: txt(x.gerente, 80),
    parceria: x.parceria === undefined ? undefined : txt(x.parceria, 80), parceriaPct: +x.parceriaPct > 0 && +x.parceriaPct < 100 ? Math.round(+x.parceriaPct * 100) / 100 : undefined,
    etapa: ETAPAS.includes(etapa) ? etapa : 'Novo lead', temp: TEMPS.includes(x.temp) ? x.temp : '',
    lembrete: dataOk(x.lembrete), notas: txt(x.notas, 5000),
    valor: isFinite(valor) && valor >= 0 ? valor : 0,
    contatos: Array.isArray(x.contatos) ? x.contatos.map(dataOk).filter(Boolean).slice(-200) : [],
    historico: Array.isArray(x.historico) ? x.historico.filter(h => h && typeof h === 'object').map(h => ({de: txt(h.de, 40), para: txt(h.para, 40), em: dataOk(h.em)})).filter(h => h.em).slice(-200) : [],
    vendaEm: /^\d{4}-\d{2}-\d{2}$/.test(x.vendaEm || '') ? x.vendaEm : undefined, unidade: x.unidade === undefined ? undefined : txt(x.unidade, 80),
    criado: dataOk(x.criado)
  };
  Object.keys(o).forEach(k => { if (x[k] === undefined || o[k] === undefined) delete o[k]; }); // não inventa campo que não veio
  return o;
}
function limparAtend(a){
  if (!a || !RE_ID.test(a.id || '') || !dataOk(a.inicio) || a.inicio.length < 16) return null;
  const o = Object.assign({}, a);
  ['titulo','local','produto','criadoPor','clienteId','eventId','iCalUID','status','tipo'].forEach(k => { if (o[k] != null) o[k] = txt(o[k], 200); });
  if (o.notas != null) o.notas = txt(o.notas, 5000);
  if (o.cliente != null) o.cliente = txt(o.cliente, 200);
  o.duracao = Math.min(Math.max(+o.duracao || 60, 5), 24 * 60);
  o.participantes = Array.isArray(o.participantes) ? o.participantes.filter(u => typeof u === 'string' && RE_ID.test(u)) : [];
  if (o.htmlLink && !/^https:\/\/(www\.google\.com|calendar\.google\.com)\//.test(String(o.htmlLink))) o.htmlLink = null;
  return o;
}
const limparPessoa = p => { p = p && typeof p === 'object' ? p : {}; const foto = typeof p.foto === 'string' && /^https:\/\/[a-z0-9.-]+\.googleusercontent\.com\//.test(p.foto) ? p.foto : '';
  return {nome: txt(p.nome, 80), email: txt(p.email, 120).toLowerCase(), foto, visto: +p.visto || 0}; };
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate()+n); return ymd(d); };
const parseD = s => { const [y,m,d] = s.slice(0,10).split('-').map(Number); return new Date(y, m-1, d); };
const parseDT = s => { const [a,b='00:00'] = s.split('T'); const d = parseD(a); const [h,mi] = b.split(':').map(Number); d.setHours(h, mi, 0, 0); return d; };
const localDT = d => `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const clamp = (v, a=0, b=1) => Math.max(a, Math.min(b, isFinite(v) ? v : 0));
const fmt = (n, dec=0) => Number(n).toLocaleString('pt-BR', {minimumFractionDigits:dec, maximumFractionDigits:dec});
const RM = matchMedia('(prefers-reduced-motion: reduce)');
const DOW = ['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'];
const DOW1 = ['D','S','T','Q','Q','S','S'];
const MES = ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
const ddmm = s => { const d = parseD(s); return `${pad(d.getDate())}/${pad(d.getMonth()+1)}`; };
const longDate = d => d.toLocaleDateString('pt-BR', {weekday:'long', day:'numeric', month:'long'});
const initials = n => (n||'?').trim().split(/\s+/).slice(0,2).map(p=>p[0]).join('').toUpperCase();
const kcalOf = m => { const v = x => Math.max(0, +x || 0); return Math.round(v(m.p)*4 + v(m.c)*4 + v(m.g)*9); };
const byKey = k => (a, b) => (a[k] > b[k] ? 1 : a[k] < b[k] ? -1 : 0);

const ICON = {
  hoje:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  clientes:'<path d="M16 20v-1.5a4 4 0 0 0-4-4H6.5a4 4 0 0 0-4 4V20"/><circle cx="9.2" cy="7.5" r="3.6"/><path d="M21.5 20v-1.5a4 4 0 0 0-3-3.9M15.6 3.9a3.6 3.6 0 0 1 0 7.1"/>',
  agenda:'<rect x="3" y="4.5" width="18" height="16.5" rx="3"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/>',
  corpo:'<path d="M22 12h-4l-3 8L9 4l-3 8H2"/>',
  estudos:'<path d="M2 5.5a2 2 0 0 1 2-2h5a3 3 0 0 1 3 3v14a2.5 2.5 0 0 0-2.5-2.5H4a2 2 0 0 1-2-2zM22 5.5a2 2 0 0 0-2-2h-5a3 3 0 0 0-3 3v14a2.5 2.5 0 0 1 2.5-2.5H20a2 2 0 0 0 2-2z"/>',
  plus:'<path d="M12 5v14M5 12h14"/>', check:'<path d="M20 6 9 17l-5-5"/>', x:'<path d="M18 6 6 18M6 6l12 12"/>',
  chev:'<path d="m9 18 6-6-6-6"/>', left:'<path d="m15 18-6-6 6-6"/>', bell:'<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/>',
  chat:'<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.6 8.6 0 0 1-3.8-.9L3 21l1.9-5.2a8.4 8.4 0 0 1-.9-3.8A8.5 8.5 0 0 1 12.5 3h.5a8.5 8.5 0 0 1 8 8z"/>',
  trash:'<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>', pin:'<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', link:'<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  dumbbell:'<path d="M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11"/>', food:'<path d="M7 3v8M4 3v5a3 3 0 0 0 6 0V3M7 11v10M17 3c-2 2-3 4-3 7h3v11"/>',
  scale:'<rect x="3" y="3" width="18" height="18" rx="5"/><path d="M8 9.5a5.5 5.5 0 0 1 8 0L13 13"/>', book:'<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/>',
  cap:'<path d="M2 9l10-5 10 5-10 5zM6 11v5c3 2 9 2 12 0v-5"/>', gear:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  users2:'<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M22 20a6.5 6.5 0 0 0-4.5-6.2"/>'
};
ICON.chart = '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>';
ICON.sun = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>';
ICON.moon = '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>';
ICON.auto = '<circle cx="12" cy="12" r="9"/><path d="M12 3v18a9 9 0 0 0 0-18z" fill="currentColor"/>';
const temaAtual = () => { try { return localStorage.getItem('foco-theme') || 'auto'; } catch(e) { return 'auto'; } };
function aplicarTema(v){
  try { localStorage.setItem('foco-theme', v); } catch(e) {}
  const root = document.documentElement; root.classList.add('theming');
  if (v === 'auto') root.removeAttribute('data-app'); else root.setAttribute('data-app', v);
  setTimeout(() => root.classList.remove('theming'), 400);
}
const ic = (n, cls='') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICON[n]||''}</svg>`;

/* ================= estado ================= */
const KEYS = ['clientes','produtos','corretores','peso','treinos','alimentacao','livros','cursos','prefs','tarefas'];
const ETAPAS = ['Novo lead','Contato feito','Visita agendada','Visita efetuada','Simulação','Análise de crédito','Crédito aprovado','Proposta','Documentação','Contrato emitido','Venda','Perdido'];
const VI = ETAPAS.indexOf('Venda');
const ATIVAS = ETAPAS.slice(0, VI);
const TEMPS = ['Quente','Morno','Frio'];
const PCORES = ['#0A84FF','#30B0C7','#34C759','#FF9500','#AF52DE','#FF2D55','#5E5CE6','#A2845E'];
// Todos os empreendimentos do repositório de apresentações + os que Franco trabalha fora dele
const CATALOGO = [["Accoi","Ilhas Gregas"],["Applausi","Applausi Villaggio Engordadouro"],["Area","Brisas da Mata"],["Area","Clube Brisas Jundiaí"],["Area","Reserva da Mata"],["Auten","Auten Jundiaí"],["Auten","Auten Serrah"],["Auten","Terrace Serra do Japi"],["Benedo","Vila San Pietro"],["Carfam","Veduta Blu"],["Casa Paulista","Lago Azul"],["Cemara","Jardim Mirante"],["Cemara","Parque Petropolis"],["Cia Brasil Urbano","Yes"],["Concx","GrandClub Esportiva Jundiaí"],["Diretiva","Kaza Alamedas"],["Diretiva","Kaza Jundiaí"],["Diretiva","Residencial Alta Vista"],["Eccoinc","Colinas da Colônia"],["Emccamp","Residencial Ravello"],["FA Oliva","Allegro"],["FA Oliva","Belong"],["FA Oliva","Chronos"],["FA Oliva","Conquista Agapeama"],["FA Oliva","Contemporâneo"],["FA Oliva","Giardino"],["FA Oliva","Jardim Conquista"],["FA Oliva","Life"],["FA Oliva","Monte Bianco"],["FA Oliva","Odeon"],["FA Oliva","Paraíso"],["FA Oliva","Quinta do Pinhal"],["FA Oliva","Soneto"],["FA Oliva","Terraço"],["FA Oliva","Vila Garibaldi"],["FA Oliva","Vila Preciosa"],["FHV","Alamedas São José"],["Fibra","Reserva Bellano"],["Fibra","Villaggio Bellano"],["GPdesurb","Granville Santo Angelo"],["Grupo Lar","La Sierra"],["Lemos","Verde Vida Jundiaí"],["Lewale","Loteamento Mosaico"],["Lewale","Reserva Santa Isabel"],["Living","Vista Park"],["Lotear","TerraCaxambu"],["Lumy","Lumy Art"],["Lumy","Lumy Jundiaí"],["Luxor","Bella Vida Santo Antonio"],["Maclucer","Altissimi"],["Maclucer","Avelã"],["Maclucer","Bellacqua"],["Maclucer","Maitá"],["Maclucer","Manawa"],["Maclucer","Nexus"],["Maclucer","Singolare"],["Maclucer","Soleggiato"],["Maclucer","Vallis"],["Maclucer","Vila Itália"],["Maclucer","Vinea"],["Maclucer","Vista Bella"],["Manduca","Forest Houses"],["Martinez","Quartieri"],["MPD","Eleve"],["MPD","Línea"],["MRV","Jardim das Araucárias"],["MRV","Jardim di Florença"],["MRV","Jardins Engordadouro"],["Palas","Jardim Atenas"],["Patriani","Epic Jundiaí"],["Plano&Plano","Fatto"],["Polo","Skyvision"],["Raposo","Volpe"],["REM","Doppio Residencial"],["Santa Angela","Altos da Avenida"],["Santa Angela","Gioviale"],["Santa Angela","Jardins do Horto"],["Santa Angela","Maxx Residencial"],["Santa Angela","Portal dos Lagos"],["Santa Angela","Reserva Castanheira"],["Santa Angela","Reserva dos Lagos"],["Santa Angela","Reserva Marajoara"],["Santa Angela","Residencial Gaudí"],["Santa Angela","Residencial Vigóre"],["Santa Angela","Resort Prime"],["Santa Angela","Torres de Ozanam"],["Santa Angela","Villagio Tunis"],["Sponchiatto","Villagio Caxambu"],["Tamboré","Tamboré"],["Tebas","Authoria"],["Tebas","Design"],["Tebas","Essence"],["Tebas","Terras da Alvorada"],["Tebas","Ávora"],["Vic Engenharia","Gran Vic Lumen"],["Vic Engenharia","Gran Vic Pulse"],["VVC","Buriti"],["VVC","Portal dos Ipês"],["VVC","Portal dos Lírios"],["Zarzur","Loteamento Vem Viver"],["ZS Urbanismo","Portal dos Pássaros"],["","Bosque das Sapucaias"],["","Colinas"],["","Garden"],["","Gran Fornari"],["","La Villa Barcelona"],["","La Villa Madrid"],["","Mistral Jundiaí"],["","Oásis"],["","Reserva di Medeiros"],["","Salas e loja 9 de Julho"],["","Santorini"],["","Trend"]];
const normNome = n => String(n||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
function catalogo(){ return CATALOGO.map(([inc, nome]) => ({id: 'c-' + normNome(nome), nome, inc, cor: PCORES[[...(inc||nome)].reduce((a, ch) => a + ch.charCodeAt(0), 0) % PCORES.length]})); }
const DEF = () => ({
  clientes: [],
  produtos: [
    {id:'gvniagara', nome:'Gran Vic Niágara', inc:'Vic Engenharia', cor:'#0A84FF', coord:true},
    {id:'gvnexus', nome:'Gran Vic Nexus', inc:'Vic Engenharia', cor:'#5E5CE6', coord:true},
    {id:'brisas', nome:'Brisas do Japi', inc:'VVC', cor:'#34C759', coord:true},
    {id:'smartape', nome:'Smart Apê Medeiros', inc:'Grupo Zarin', cor:'#FF9500', coord:true},
    {id:'villagio', nome:'Villagio dos Eucaliptos', inc:'Emccamp', cor:'#30B0C7', coord:true}
  ].concat(catalogo()),
  prefs: {catalogo: 1},
  corretores: [{id:'eu', nome:'Eu'}],
  peso: {items: [], meta: null},
  treinos: {rotinas: [], feitos: []},
  alimentacao: {metas: null, refeicoes: []},
  livros: {items: [], meta: 12, log: []},
  cursos: {items: []},
  tarefas: []
});
let S = DEF();
let me = null;             // usuário Firebase
let fdb = null;            // Firestore
let atend = [];            // atendimentos compartilhados
let people = {};           // diretório de usuários do app {uid:{nome,email,foto}}
const gcache = {};         // eventos Google por dia
const ui = {
  tab: 'hoje', clientesFiltroCor: 'todos', clientesFiltroProd: 'todos', clientesEtapa: null,
  corpo: 'peso', pesoPeriodo: 30, estudos: 'leitura', agendaDia: today(), cursoAberto: null
};
const TABS = [['hoje','Hoje'],['clientes','Clientes'],['agenda','Agenda'],['corpo','Corpo'],['estudos','Estudos']];

const P = id => S.produtos.find(p => p.id === id) || {nome:'Sem produto', cor:'#8E8E93'};
const B = id => S.corretores.find(c => c.id === id) || (String(id).startsWith('sh-') ? {nome: (recebidosMap[id.slice(3)] || {}).corretorNome || 'Parceiro'} : {nome:'—'});
/* ---------- clientes compartilhados ----------
   compartilhados/{id}: {dono, membros:[uid], cliente:{...}, cal:{uid: eventId}, atualizado, atualizadoPor} */
let recebidos = [], recebidosMap = {}, sharesMeus = {};
const CLI = () => S.clientes.concat(recebidos);
const findCli = id => CLI().find(c => c.id === id);
const CAMPOS_CLI = ['nome','fone','produtoId','gerente','parceria','parceriaPct','etapa','temp','lembrete','notas','valor','contatos','historico','vendaEm','unidade','criado'];
function snapCliente(c){ const o = {}; CAMPOS_CLI.forEach(k => { if (c[k] !== undefined) o[k] = c[k]; }); o.produtoNome = P(c.produtoId).nome; o.corretorNome = c._recebido ? (c.corretorNome || '') : B(c.corretorId).nome; return o; }
async function pushShare(c){
  const sid = c._recebido ? c._share : c.shareId; if (!sid || !fdb || c._soLeitura) return;
  const upd = {cliente: snapCliente(c), atualizado: Date.now(), atualizadoPor: me.uid};
  if (c._recebido) upd['cal.' + me.uid] = c.calEventId || null;
  try { await refShare(sid).update(upd); } catch(e) { toast('Salvo, mas não deu para atualizar o compartilhamento: ' + e.message, true); }
}
function salvarCli(c){ if (!c._recebido) save('clientes'); pushShare(c); }
/* Duas formas de guardar o compartilhamento:
   - "compartilhados/{id}" (membros: dono e parceiros editam) quando as regras do banco já permitem;
   - "atendimentos/{id}" com tipo "cliente" (já liberado hoje: o dono edita, o parceiro acompanha). */
let unsubSh = null, docsC = [], docsA = [];
const refShare = sid => sid.startsWith('a:') ? fdb.doc('atendimentos/' + sid.slice(2)) : fdb.doc('compartilhados/' + sid);
function reconstruirShares(){
  const novos = [], mapa = {}; sharesMeus = {}; let mudouLocal = false;
  const todos = docsC.map(x => Object.assign({}, x, {sid: x.id})).concat(docsA.map(x => Object.assign({}, x, {sid: 'a:' + x.id, dono: x.criadoPor, membros: x.participantes || [], soLeitura: true})));
  todos.forEach(x => {
    if (!x.cliente || typeof x.cliente !== 'object' || !RE_ID.test(x.id || '') || typeof x.dono !== 'string') return;
    const cli = limparCliente(x.cliente), atualizado = +x.atualizado || 0;
    x = Object.assign({}, x, {cliente: cli, atualizado, membros: Array.isArray(x.membros) ? x.membros.filter(u => typeof u === 'string' && RE_ID.test(u)) : []});
    const calMeu = x.cal && typeof x.cal === 'object' && typeof x.cal[me.uid] === 'string' ? x.cal[me.uid] : null;
    if (x.dono === me.uid) {
      sharesMeus[x.sid] = x;
      const c = S.clientes.find(k => k.shareId === x.sid);
      if (c && x.atualizadoPor !== me.uid && atualizado > (c.shareSync || 0)) {
        // o id do produto é do cadastro do parceiro: não copia; acha o MEU produto pelo nome
        CAMPOS_CLI.forEach(k => { if (k !== 'criado' && k !== 'produtoId' && cli[k] !== undefined) c[k] = cli[k]; });
        if (cli.produtoNome) { const p = S.produtos.find(z => normNome(z.nome) === normNome(cli.produtoNome)); if (p) c.produtoId = p.id; }
        c.shareSync = atualizado; mudouLocal = true;
      }
    } else {
      mapa[x.sid] = x;
      const p = S.produtos.find(z => z.id === cli.produtoId) || S.produtos.find(z => normNome(z.nome) === normNome(cli.produtoNome || ''));
      novos.push(Object.assign({}, cli, {id: 'sh' + x.sid.replace(':', '_'), _recebido: true, _share: x.sid, _soLeitura: !!x.soLeitura, _dono: x.dono, corretorId: 'sh-' + x.sid, corretorNome: cli.corretorNome || '', produtoId: p ? p.id : '', calEventId: calMeu}));
    }
  });
  recebidos = novos; recebidosMap = mapa; agendarPlanilha();
  loadPeople([...new Set(todos.flatMap(x => x.membros || []))]).then(() => { if (!$('#sheetWrap').classList.contains('open')) render(false); });
  if (mudouLocal) save('clientes');
}
function watchCompartilhados(){
  if (unsubSh) unsubSh();
  unsubSh = fdb.collection('compartilhados').where('membros', 'array-contains', me.uid).onSnapshot(qs => { docsC = qs.docs.map(d => Object.assign({id: d.id}, d.data())); reconstruirShares(); }, () => { docsC = []; });
}
async function compartilharCliente(c, uids){
  uids = [...new Set(uids)].filter(u => u !== me.uid);
  const base = {cliente: snapCliente(c), atualizado: Date.now(), atualizadoPor: me.uid};
  if (!c.shareId) {
    if (!uids.length) return;
    try { const ref = await fdb.collection('compartilhados').add(Object.assign({dono: me.uid, membros: [me.uid, ...uids], cal: {}, criado: Date.now()}, base)); c.shareId = ref.id; }
    catch(e) { if (e.code !== 'permission-denied') throw e;
      const ref = await fdb.collection('atendimentos').add(Object.assign({tipo: 'cliente', titulo: 'Cliente compartilhado', criadoPor: me.uid, participantes: [me.uid, ...uids], status: 'ativo', criado: Date.now()}, base)); c.shareId = 'a:' + ref.id; }
    c.shareSync = Date.now(); save('clientes');
  } else if (!uids.length) {
    await refShare(c.shareId).delete(); delete c.shareId; save('clientes');
  } else {
    await refShare(c.shareId).update(Object.assign(c.shareId.startsWith('a:') ? {participantes: [me.uid, ...uids]} : {membros: [me.uid, ...uids]}, base));
  }
}

/* ================= Firebase ================= */
const configOk = CFG.firebase && CFG.firebase.apiKey && CFG.firebase.apiKey !== 'PREENCHER';
let auth = null;
if (configOk) {
  firebase.initializeApp(CFG.firebase);
  auth = firebase.auth();
  fdb = firebase.firestore();
  try { fdb.enablePersistence({synchronizeTabs:true}).catch(()=>{}); } catch(e) {}
}

let syncState = 'ok';
function setSync(s){ syncState = s; const el = $('#syncInd'); if (el) { el.className = 'sync ' + s; el.lastChild.textContent = syncLabel(); } }
const syncLabel = () => ({ok:'Salvo na sua conta', saving:'Salvando…', err:'Sem conexão, tentando de novo'})[syncState];

const pending = new Set(); let saveTimer, flushFalhas = 0;
addEventListener('offline', () => toast('Sem internet: o que você registrar fica guardado no aparelho e sobe quando a conexão voltar.', true));
addEventListener('online', () => { if (pending.size) flush(); });
// Seções cuja leitura falhou: NUNCA gravar por cima, senão a lista vazia apagaria o que está na nuvem.
const naoCarregado = new Set(); let avisouNaoCarregado = 0;
function save(...ks){
  const travadas = ks.filter(k => naoCarregado.has(k));
  if (travadas.length && Date.now() - avisouNaoCarregado > 4000) { avisouNaoCarregado = Date.now(); toast('Seus dados ainda não carregaram. Nada foi salvo; aguarde ou recarregue o app.', true); }
  ks = ks.filter(k => !naoCarregado.has(k));
  ks.forEach(k => pending.add(k));
  clearTimeout(saveTimer); saveTimer = setTimeout(flush, 350);
}
async function flush(){
  if (!me || !fdb || !pending.size) return;
  const ks = [...pending].filter(k => !naoCarregado.has(k)); pending.clear(); if (!ks.length) return; setSync('saving');
  try {
    const batch = fdb.batch();
    ks.forEach(k => batch.set(fdb.doc(`users/${me.uid}/dados/${k}`), {v: S[k], at: Date.now()}));
    await batch.commit(); setSync('ok'); agendarFila();
    if (ks.some(k => ['clientes','produtos','corretores'].includes(k))) agendarPlanilha();
  } catch(e) {
    ks.forEach(k => pending.add(k));
    if (syncState !== 'err') toast('Não deu para salvar na nuvem agora. Seus dados continuam no aparelho e o app tenta de novo sozinho.', true);
    setSync('err'); setTimeout(flush, Math.min(60000, 5000 * (flushFalhas = (flushFalhas || 0) + 1)));  // espera cada vez mais, até 1 min
    return;
  }
  flushFalhas = 0;
}

// Lê uma seção; tenta 3 vezes. Devolve null se não conseguiu (diferente de "não existe", que é conta nova).
async function lerSecao(k){
  for (let t = 0; t < 3; t++) {
    try { return await fdb.doc(`users/${me.uid}/dados/${k}`).get(); }
    catch(e) { await new Promise(r => setTimeout(r, 800 * (t + 1))); }
  }
  return null;
}
// Fica tentando as seções que falharam; quando chegam, liberam o salvamento e a tela atualiza.
let tentarFaltandoTimer = null;
function tentarFaltando(){
  clearTimeout(tentarFaltandoTimer);
  if (!naoCarregado.size || !me) return;
  tentarFaltandoTimer = setTimeout(async () => {
    const d = DEF();
    for (const k of [...naoCarregado]) { const s = await lerSecao(k); if (s) { S[k] = (s.exists && s.data().v !== undefined) ? s.data().v : d[k]; naoCarregado.delete(k); } }
    if (!naoCarregado.size) { toast('Dados carregados'); render(false); } else tentarFaltando();
  }, 10000);
}
async function loadUserData(){
  naoCarregado.clear();
  const snaps = await Promise.all(KEYS.map(lerSecao));
  const d = DEF();
  snaps.forEach((s, i) => { const k = KEYS[i]; if (!s) naoCarregado.add(k); S[k] = (s && s.exists && s.data().v !== undefined) ? s.data().v : d[k]; });
  if (naoCarregado.size) { toast('Não deu para carregar todos os seus dados. Nada será apagado; tentando de novo…', true); tentarFaltando(); }
  if (!S.corretores.length) S.corretores = d.corretores;
  if (!Array.isArray(S.tarefas)) S.tarefas = [];
  let mig = false; S.clientes.forEach(c => { if (c.etapa === 'Visita') { c.etapa = 'Visita agendada'; mig = true; } }); if (mig) save('clientes');
  if ((!S.prefs || !S.prefs.catalogo) && !naoCarregado.has('prefs') && !naoCarregado.has('produtos')) { // completa a lista com todos os empreendimentos, uma vez
    const have = new Set(S.produtos.map(p => normNome(p.nome)));
    d.produtos.forEach(p => { const ex = S.produtos.find(x => normNome(x.nome) === normNome(p.nome)); if (ex) { if (!ex.inc) ex.inc = p.inc; if (p.coord) ex.coord = true; } else if (!have.has(normNome(p.nome))) S.produtos.push(p); });
    S.prefs = Object.assign({}, S.prefs, {catalogo: 1}); save('produtos', 'prefs');
  }
  const eu = S.corretores.find(c => c.id === 'eu'); if (eu && eu.nome === 'Eu') eu.nome = (me.displayName || 'Eu').split(' ')[0];
}

let unsubAt = null;
function watchAtendimentos(){
  if (unsubAt) unsubAt();
  unsubAt = fdb.collection('atendimentos').where('participantes', 'array-contains', me.uid)
    .onSnapshot(qs => {
      const tudo = qs.docs.map(d => ({id: d.id, ...d.data()})); atend = tudo.filter(x => x.tipo !== 'cliente').map(limparAtend).filter(Boolean); docsA = tudo.filter(x => x.tipo === 'cliente'); reconstruirShares(); agendarFila();
      const ids = new Set(); atend.forEach(a => (a.participantes||[]).forEach(u => ids.add(u)));
      loadPeople([...ids]).then(() => render(false));
    }, () => {});
}
async function loadPeople(ids){
  const miss = ids.filter(i => !people[i]);
  await Promise.all(miss.map(i => fdb.doc('users/' + i).get().then(s => { if (s.exists) people[i] = limparPessoa(s.data()); }).catch(()=>{})));
}
async function loadDirectory(){
  try { const qs = await fdb.collection('users').get(); qs.docs.forEach(d => { if (RE_ID.test(d.id)) people[d.id] = limparPessoa(d.data()); }); } catch(e) {}
}

/* ================= Google Agenda ================= */
// Token da Google Agenda guardado no aparelho para não desconectar ao recarregar o app.
// A Google faz cada token valer 1 hora; quando vence, o app renova sozinho no primeiro toque (ver renovarAgenda).
let tok = null, tokExp = 0, tokScp = '';
try { sessionStorage.removeItem('foco-gtok'); } catch(e) {}   // versões antigas usavam sessionStorage
try { const t = JSON.parse(localStorage.getItem('foco-gtok') || 'null'); if (t && t.exp > Date.now()) { tok = t.v; tokExp = t.exp; tokScp = typeof t.s === 'string' ? t.s : ''; } } catch(e) {}
function setTok(v, secs, scp){
  tok = v; tokExp = Date.now() + ((secs||3600) - 120) * 1000; tokScp = typeof scp === 'string' ? scp : '';
  try { localStorage.setItem('foco-gtok', JSON.stringify({v, exp: tokExp, s: tokScp})); localStorage.setItem('foco-agenda', '1'); } catch(e) {}
  if (temTokPlan()) agendarPlanilha();
}
// Se a agenda já foi conectada antes e o token venceu, renova no primeiro toque do usuário
// (o navegador só deixa abrir a janelinha da Google dentro de um toque; como a permissão já foi dada, ela abre e fecha sozinha).
let renovando = false;
function renovarAgenda(){
  let conectada = false; try { conectada = localStorage.getItem('foco-agenda') === '1'; } catch(e) {}
  if (!me || !conectada || (hasTok() && (!planilhaLigada() || temTokPlan())) || renovando || !window.google || !google.accounts || !google.accounts.oauth2) return;
  renovando = true; requestTok().catch(() => {}).finally(() => { renovando = false; });
}
addEventListener('pointerdown', renovarAgenda, true);
const hasTok = () => !!tok && Date.now() < tokExp;
const temTokPlan = () => hasTok() && tokScp.split(' ').includes(SCOPE_PLAN);
const planilhaLigada = () => !!(S.prefs && typeof S.prefs.planilhaId === 'string' && /^[A-Za-z0-9_-]{20,100}$/.test(S.prefs.planilhaId));
let tokPendente = null;   // pedidos ao mesmo tempo usam a mesma janela da Google
function requestTok(comPlanilha){
  if (tokPendente) return tokPendente;
  const escopo = SCOPE + ((comPlanilha || planilhaLigada()) ? ' ' + SCOPE_PLAN : '');
  return tokPendente = new Promise((res, rej) => {
    if (!window.google || !google.accounts || !google.accounts.oauth2) return rej(new Error('Google ainda carregando, tente de novo.'));
    const c = google.accounts.oauth2.initTokenClient({
      client_id: CFG.googleClientId, scope: escopo, hint: me && me.email,
      callback: r => { if (r.error) rej(new Error(r.error_description || r.error)); else { setTok(r.access_token, +r.expires_in, r.scope); res(tok); } },
      error_callback: e => rej(new Error(e.type === 'popup_closed' ? 'Janela fechada antes de liberar a agenda.' : 'Não deu para conectar a agenda.'))
    });
    c.requestAccessToken({prompt: ''});
    setTimeout(() => rej(new Error('A janela da Google não respondeu. Tente de novo.')), 120000);   // não deixa o botão girando para sempre
  }).finally(() => { tokPendente = null; });
}
async function cal(path, opts={}, retry=true){
  if (!hasTok()) await requestTok();
  const r = await fetch('https://www.googleapis.com/calendar/v3/' + path, {
    ...opts, headers: {'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json', ...(opts.headers||{})}
  });
  if (r.status === 401 && retry) { tok = null; await requestTok(); return cal(path, opts, false); }
  if (!r.ok) { let m = 'Erro ' + r.status; try { m = (await r.json()).error.message || m; } catch(e) {} throw new Error(m); }
  return r.status === 204 ? null : r.json();
}
/* ================= Planilha Google dos clientes =================
   Quem liga em Ajustes ganha uma planilha só sua no Google Drive ("Foco · Clientes"), que o Foco
   reescreve sozinho a cada mudança nos clientes. Serve para outras ferramentas (como o resumo diário)
   lerem os clientes sem entrar no Foco. A planilha é privada: fica no Drive da pessoa, sem link aberto. */
const PLAN_CAB = ['Cliente','Telefone','Empreendimento','Corretor','Gerente','Etapa','Temperatura','Próximo retorno','Renda (das anotações)','Valor','Unidade','Último contato','Última movimentação','Venda em','Cadastrado em','Origem','Anotações'];
let planTimer = null, planPendente = false, planFila = Promise.resolve(), planUltimoHash = '';
function planInfo(){ try { return JSON.parse(localStorage.getItem('foco-planilha') || '{}') || {}; } catch(e) { return {}; } }
function planInfoSet(o){ try { localStorage.setItem('foco-planilha', JSON.stringify(Object.assign(planInfo(), o))); } catch(e) {} }
function fmtPlanData(v){
  if (typeof v !== 'string' || !v) return '';
  if (/Z$|[+-]\d{2}:\d{2}$/.test(v)) {   // horário com fuso (histórico do funil): mostra no horário de São Paulo
    const d = new Date(v); if (isNaN(d)) return '';
    return new Intl.DateTimeFormat('pt-BR', {timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'}).format(d).replace(',', '');
  }
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/); if (!m) return '';
  return `${m[3]}/${m[2]}/${m[1]}${m[4] ? ` ${m[4]}:${m[5]}` : ''}`;
}
function planLinhas(comId){
  const ordem = c => { const i = ETAPAS.indexOf(c.etapa); return i < 0 ? 99 : (c.etapa === 'Perdido' ? 98 : c.etapa === 'Venda' ? 97 : i); };
  const cs = CLI().slice().sort((a, b) => ordem(a) - ordem(b) || String(a.nome || '').localeCompare(String(b.nome || '')));
  return cs.map(c => {
    const notas = typeof c.notas === 'string' ? c.notas : '';
    const renda = (notas.split(/\r?\n/).find(l => /renda/i.test(l)) || '').trim().slice(0, 200);
    const hist = Array.isArray(c.historico) ? c.historico : [], cont = Array.isArray(c.contatos) ? c.contatos : [];
    const datas = [c.criado, hist.length ? hist[hist.length - 1].em : '', cont.length ? cont[cont.length - 1] : ''].filter(x => typeof x === 'string' && x);
    const ultMov = datas.sort((x, y) => new Date(x) - new Date(y)).pop() || '';
    const valor = +c.valor || 0;
    return [
      c.nome || '', c.fone || '', c._recebido ? (c.produtoNome || P(c.produtoId).nome) : P(c.produtoId).nome,
      c._recebido ? (c.corretorNome || 'Parceiro') : B(c.corretorId || 'eu').nome, c.gerente || '',
      c.etapa || '', c.temp || '', fmtPlanData(c.lembrete), renda, valor ? valor.toLocaleString('pt-BR', {style: 'currency', currency: 'BRL'}) : '',
      c.unidade || '', fmtPlanData(cont.length ? cont[cont.length - 1] : ''), fmtPlanData(ultMov), fmtPlanData(c.vendaEm), fmtPlanData(c.criado),
      c._recebido ? 'Compartilhado comigo' : 'Meu', notas
    ].concat(comId ? [c.id || ''] : []).map(x => String(x == null ? '' : x).slice(0, 5000));
  });
}
async function sheetsApi(path, opts={}, retry=true){
  if (!temTokPlan()) throw new Error('sem-token');
  const r = await fetch('https://sheets.googleapis.com/v4/spreadsheets' + path, {
    ...opts, headers: {'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json', ...(opts.headers||{})}
  });
  if (r.status === 401 && retry) { tok = null; throw new Error('sem-token'); }
  if (!r.ok) { let m = 'Erro ' + r.status; try { m = (await r.json()).error.message || m; } catch(e) {} const e = new Error(m); e.status = r.status; throw e; }
  return r.json();
}
// Pede para copiar daqui a pouco (várias mudanças seguidas viram uma cópia só).
function agendarPlanilha(){
  if (!me || !planilhaLigada()) return;
  if (!temTokPlan()) { planPendente = true; return; }   // copia quando o Google renovar a permissão (no próximo toque)
  clearTimeout(planTimer); planTimer = setTimeout(() => { copiarPlanilha(false).catch(() => {}); }, 4000);
}
/* ---------- Leitura de volta: o que for mudado na planilha entra no Foco ----------
   Só na conta do administrador (CFG.admin) e só nos clientes DELE: clientes compartilhados por outras
   pessoas são ignorados, e nenhum outro usuário é tocado. Como distinguir uma mudança feita na planilha
   de uma cópia vinda do app: a cada cópia o Foco grava as mesmas linhas numa aba escondida ("base").
   Na próxima vez, o que estiver diferente entre a aba Clientes e a base foi mudado na planilha. */
const PLAN_BASE = 'Base do Foco (não mexer)';
const PLAN_COL_ID = 'ID (não mexer)';
const PLAN_COMO_EDITAR = 'Mude a célula na aba Clientes e o Foco aplica quando estiver aberto. Cliente novo: linha nova com o nome e a coluna ID vazia. Não mexa na coluna ID nem na aba escondida. Apagar uma linha não apaga o cliente (a linha volta). Renda, Última movimentação, Cadastrado em e Origem são calculadas e não são lidas. Clientes "Compartilhado comigo" só mudam no Foco. Datas: dd/mm/aaaa ou dd/mm/aaaa hh:mm.';
const leituraLigada = () => planilhaLigada() && souAdmin() && !(S.prefs && S.prefs.planilhaLer === false);
let planBaseOk = '', planUltimaLeitura = null;
const colLetra = n => { let t = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) t = String.fromCharCode(65 + (n - 1) % 26) + t; return t; };
const fmtAgora = d => new Intl.DateTimeFormat('pt-BR', {timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'}).format(d).replace(',', '');
async function garantirBase(id){
  if (planBaseOk === id) return;
  const r = await sheetsApi(`/${id}?fields=${encodeURIComponent('sheets.properties.title')}`);
  if (!((r && r.sheets) || []).some(x => x.properties && x.properties.title === PLAN_BASE))
    await sheetsApi(`/${id}:batchUpdate`, {method: 'POST', body: JSON.stringify({requests: [{addSheet: {properties: {title: PLAN_BASE, hidden: true}}}]})});
  planBaseOk = id;
}
// "04/12/2026", "4/12/26 14:30", "2026-12-04", "2026-12-04T14:30" → {d: 'AAAA-MM-DD', h: 'HH:MM' ou ''}; inválida → null
function lerDataPlan(v){
  v = String(v || '').trim(); let y, m, d, h = '', mi = '';
  let x = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::\d{2})?)?$/);
  if (x) { d = +x[1]; m = +x[2]; y = +x[3] < 100 ? 2000 + +x[3] : +x[3]; h = x[4]; mi = x[5]; }
  else if ((x = v.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2})?)?$/))) { y = +x[1]; m = +x[2]; d = +x[3]; h = x[4]; mi = x[5]; }
  else return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d || y < 2000 || y > 2100) return null;
  if (h !== undefined && h !== '' && (+h > 23 || +mi > 59)) return null;
  return {d: `${y}-${pad(m)}-${pad(d)}`, h: h ? `${pad(+h)}:${mi}` : ''};
}
// Aplica uma célula mudada no cliente. Devolve '' se aplicou, ou o motivo de ter ignorado.
function aplicarCelula(c, k, v, novo){
  switch (k) {
    case 0: if (!v) return 'o nome não pode ficar vazio'; c.nome = txt(v, 120); return '';
    case 1: c.fone = txt(v, 40).replace(/[^\d+()\- ]/g, ''); return '';
    case 2: { if (!v) { c.produtoId = ''; return ''; }
      const p = S.produtos.find(z => normNome(z.nome) === normNome(v));
      if (!p) return `empreendimento "${v.slice(0, 60)}" não está cadastrado no Foco`; c.produtoId = p.id; return ''; }
    case 3: { if (!v) { c.corretorId = 'eu'; return ''; }
      let b = S.corretores.find(z => normNome(z.nome) === normNome(v));
      if (!b) { const pn = normNome(v.split(/\s+/)[0]), xs = S.corretores.filter(z => normNome(String(z.nome).split(/\s+/)[0]) === pn); if (xs.length === 1) b = xs[0]; }
      if (!b) { b = {id: uid(), nome: txt(v, 80)}; S.corretores.push(b); save('corretores'); }
      c.corretorId = b.id; return ''; }
    case 4: if (v) c.gerente = txt(v, 80); else delete c.gerente; return '';
    case 5: { const e = ETAPAS.find(z => normNome(z) === normNome(v)) || (normNome(v) === 'visita' ? 'Visita agendada' : '');
      if (!e) return `etapa "${v.slice(0, 40)}" não existe (use: ${ETAPAS.join(', ')})`;
      if (novo) { c.etapa = e; marcarVenda(c); } else mudarEtapa(c, e); return ''; }
    case 6: { if (!v) { c.temp = ''; return ''; } const t = TEMPS.find(z => normNome(z) === normNome(v));
      if (!t) return `temperatura "${v.slice(0, 30)}" não existe (use Quente, Morno ou Frio)`; c.temp = t; return ''; }
    case 7: { if (!v) { c.lembrete = ''; return ''; } const d = lerDataPlan(v); if (!d) return `data de retorno "${v.slice(0, 30)}" não foi entendida`;
      c.lembrete = d.d + 'T' + (d.h || '23:59'); return ''; }
    case 9: { if (!v) { c.valor = 0; return ''; } const n = parseBRL(v); if (!n) return `valor "${v.slice(0, 30)}" não foi entendido`; c.valor = n; return ''; }
    case 10: if (v) c.unidade = txt(v, 80); else delete c.unidade; return '';
    case 11: { if (!v) return 'último contato não se apaga pela planilha'; const d = lerDataPlan(v); if (!d) return `data de contato "${v.slice(0, 30)}" não foi entendida`;
      (c.contatos = c.contatos || []).push(d.d + 'T' + (d.h || localDT(new Date()).slice(11, 16))); return ''; }
    case 13: { if (!v) { if (c.etapa !== 'Venda') delete c.vendaEm; return ''; } const d = lerDataPlan(v); if (!d) return `data da venda "${v.slice(0, 30)}" não foi entendida`;
      c.vendaEm = d.d; return ''; }
    case 16: c.notas = String(v).slice(0, 5000); return '';
    default: return `a coluna "${PLAN_CAB[k]}" é calculada pelo Foco e não é lida`;
  }
}
async function lerDaPlanilha(id){
  if (['clientes', 'produtos', 'corretores'].some(k => naoCarregado.has(k))) return null;
  const W = PLAN_CAB.length + 1, fim = colLetra(W);
  const rg = [`'Clientes'!A1:${fim}`, `'${PLAN_BASE}'!A1:${fim}`].map(x => 'ranges=' + encodeURIComponent(x)).join('&');
  const r = await sheetsApi(`/${id}/values:batchGet?${rg}&valueRenderOption=FORMATTED_VALUE`);
  const vr = (r && r.valueRanges) || [];
  const norm = row => { const a = Array.isArray(row) ? row.slice(0, W).map(x => String(x == null ? '' : x).trim()) : []; while (a.length < W) a.push(''); return a; };
  const plan = ((vr[0] && vr[0].values) || []).map(norm), base = ((vr[1] && vr[1].values) || []).map(norm);
  const cab = PLAN_CAB.concat([PLAN_COL_ID]).join('\u0001');
  // Base ainda não existe (primeira cópia depois de ligar) ou cabeçalho mexido: não aplica nada, a cópia arruma.
  if (!base.length || base[0].join('\u0001') !== cab) return {diferente: true};
  if (!plan.length || plan[0].join('\u0001') !== cab) { planUltimaLeitura = {quando: fmtAgora(new Date()), aplicadas: 0, ignoradas: ['o cabeçalho da aba Clientes foi mudado; nada foi lido e a aba foi refeita']}; return {diferente: true}; }
  const baseMap = new Map(); base.slice(1).forEach(b => { if (b[W - 1]) baseMap.set(b[W - 1], b); });
  const ign = [], mudados = new Set(), novos = [], idsNovos = [], vistos = new Set();
  let diferente = plan.length !== base.length, aplicadas = 0;
  const quem = (i, row) => `linha ${i + 1}${row[0] ? ' (' + row[0].slice(0, 40) + ')' : ''}`;
  plan.slice(1).forEach((row, j) => {
    const i = j + 1, cid = row[W - 1];
    if (!cid) {
      if (!row.slice(0, W - 1).some(Boolean)) return;
      diferente = true;
      if (!row[0]) { ign.push(`${quem(i, row)}: linha nova sem nome`); return; }
      novos.push({i, row}); return;
    }
    if (vistos.has(cid)) { diferente = true; ign.push(`${quem(i, row)}: ID repetido (linha copiada?)`); return; }
    vistos.add(cid);
    const b = baseMap.get(cid);
    if (!b) { diferente = true; ign.push(`${quem(i, row)}: ID desconhecido`); return; }
    const ks = []; for (let k = 0; k < W - 1; k++) if (row[k] !== b[k]) ks.push(k);
    if (!ks.length) return;
    diferente = true;
    const c = S.clientes.find(x => x.id === cid);
    if (!c) { ign.push(`${quem(i, row)}: ${findCli(cid) ? 'cliente compartilhado com você; mude no Foco' : 'esse cliente não existe mais no Foco'}`); return; }
    ks.forEach(k => { const m = aplicarCelula(c, k, row[k], false); if (m) ign.push(`${quem(i, row)}: ${m}`); else { aplicadas++; mudados.add(c); } });
  });
  baseMap.forEach((b, cid) => { if (!vistos.has(cid)) { diferente = true; ign.push(`${b[0] || 'cliente'}: a linha foi apagada na planilha; o cliente continua no Foco`); } });
  // Clientes novos: primeiro grava o ID na linha, para nunca criar o mesmo cliente duas vezes
  novos.forEach(({i, row}) => {
    const c = {id: uid(), criado: new Date().toISOString(), contatos: [], nome: '', fone: '', produtoId: '', corretorId: 'eu', etapa: 'Novo lead', temp: '', lembrete: today() + 'T23:59', notas: ''};
    for (let k = 0; k < W - 1; k++) if (row[k] && ![8, 12, 14, 15].includes(k)) { const m = aplicarCelula(c, k, row[k], true); if (m) ign.push(`${quem(i, row)}: ${m}`); }
    if (!c.nome) return;
    idsNovos.push({i, c});
  });
  if (idsNovos.length) {
    await sheetsApi(`/${id}/values:batchUpdate`, {method: 'POST', body: JSON.stringify({valueInputOption: 'RAW', data: idsNovos.map(({i, c}) => ({range: `'Clientes'!${fim}${i + 1}`, values: [[c.id]]}))})});
    idsNovos.forEach(({c}) => { S.clientes.push(c); mudados.add(c); aplicadas++; });
  }
  if (aplicadas || ign.length) planUltimaLeitura = {quando: fmtAgora(new Date()), aplicadas, ignoradas: ign.slice(0, 40)};
  if (mudados.size) {
    // Lembrete na Google Agenda acompanha a mudança, como quando o cliente é editado no app
    for (const c of mudados) {
      const novo = idsNovos.some(x => x.c === c);
      if (hasTok() && (c.calEventId || (novo && lembreteAuto()))) { try { await syncClienteCal(c, true); } catch(e) {} }
    }
    save('clientes'); mudados.forEach(c => { if (c.shareId) pushShare(c); });
    planInfoSet({leitura: new Date().toISOString(), aplicadas});
    if (!$('#sheetWrap').classList.contains('open')) render(false);
    toast(aplicadas === 1 ? '1 alteração da planilha aplicada no Foco' : `${aplicadas} alterações da planilha aplicadas no Foco`);
  }
  return {diferente, aplicadas};
}
// Com o Foco aberto, confere a planilha de vez em quando e ao voltar para o app
setInterval(() => { if (me && !document.hidden && leituraLigada()) agendarPlanilha(); }, 2 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (me && !document.hidden && leituraLigada()) agendarPlanilha(); });
function copiarPlanilha(forcar){
  return planFila = planFila.catch(() => {}).then(async () => {
    if (!me || !planilhaLigada() || naoCarregado.has('clientes')) return;
    if (!temTokPlan()) { planPendente = true; return; }
    planPendente = false;
    const id = S.prefs.planilhaId, ler = leituraLigada();
    try {
      // 1) Antes de reescrever, traz para o Foco o que foi mudado direto na planilha (só na conta do administrador).
      //    Assim a cópia nunca apaga uma alteração feita lá.
      if (ler) {
        await garantirBase(id);
        const r = await lerDaPlanilha(id);
        if (r && r.diferente) forcar = true;
      }
      const linhas = planLinhas(ler);
      const hash = JSON.stringify(linhas);
      if (!forcar && hash === planUltimoHash) return;
      const agora = new Date();
      const quando = fmtAgora(agora);
      const cab = ler ? PLAN_CAB.concat([PLAN_COL_ID]) : PLAN_CAB;
      const sinc = [['Última cópia', quando], ['Última cópia (ISO)', agora.toISOString()], ['Clientes na planilha', String(linhas.length)], ['Conta', me.email || ''], ['Origem', 'App Foco (copiado sozinho a cada mudança)']];
      if (ler) {
        const ul = planUltimaLeitura || {};
        sinc.push(['Leitura da planilha', 'Ligada: o Foco aplica nos clientes desta conta o que for mudado na aba Clientes'],
          ['Última leitura com alterações', ul.quando || ''], ['Aplicadas nessa leitura', String(ul.aplicadas || 0)], ['Ignoradas nessa leitura', (ul.ignoradas || []).join(' | ').slice(0, 5000)],
          ['Como editar', PLAN_COMO_EDITAR]);
      }
      const data = [
        {range: "'Clientes'!A1", values: [cab, ...linhas]},
        {range: "'Sincronização'!A1", values: sinc}
      ];
      if (ler) data.push({range: `'${PLAN_BASE}'!A1`, values: [cab, ...linhas]});
      // escreve primeiro e só depois limpa o que sobrou: a planilha nunca fica vazia no meio da cópia
      await sheetsApi(`/${id}/values:batchUpdate`, {method: 'POST', body: JSON.stringify({valueInputOption: 'RAW', data})});
      const sobra = [`'Clientes'!A${linhas.length + 2}:Z`];
      if (souAdmin()) sobra.push(`'Clientes'!${colLetra(cab.length + 1)}1:Z`, `'Sincronização'!A${sinc.length + 1}:Z`);   // ao desligar a leitura, some a coluna ID e as linhas extras
      if (ler) sobra.push(`'${PLAN_BASE}'!A${linhas.length + 2}:Z`);
      await sheetsApi(`/${id}/values:batchClear`, {method: 'POST', body: JSON.stringify({ranges: sobra})});
      planUltimoHash = hash; planInfoSet({ultima: agora.toISOString(), erro: ''});
    } catch(e) {
      if (e.message === 'sem-token') { planPendente = true; return; }
      planInfoSet({erro: e.status === 404 ? 'A planilha não foi encontrada (foi apagada?). Conecte de novo em Ajustes.' : e.message});
      throw e;
    }
  });
}

async function conectarPlanilha(){
  await requestTok(true);
  if (!temTokPlan()) throw new Error('Para copiar os clientes, marque a permissão do Google Drive na janela da Google.');
  if (!planilhaLigada()) {
    const r = await sheetsApi('', {method: 'POST', body: JSON.stringify({
      properties: {title: 'Foco · Clientes', locale: 'pt_BR', timeZone: TZ},
      sheets: [{properties: {title: 'Clientes', gridProperties: {frozenRowCount: 1}}}, {properties: {title: 'Sincronização'}}]
    })});
    if (!r || typeof r.spreadsheetId !== 'string') throw new Error('A Google não devolveu a planilha criada.');
    S.prefs = Object.assign({}, S.prefs, {planilhaId: r.spreadsheetId}); save('prefs');
  }
  planUltimoHash = '';
  await copiarPlanilha(true);
}

async function loadGoogleDay(day){
  if (!hasTok() || gcache[day] === 'loading') return;
  gcache[day] = 'loading';
  try {
    const a = parseD(day), b = parseD(addDays(day, 1));
    const q = new URLSearchParams({timeMin: a.toISOString(), timeMax: b.toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '50'});
    const r = await cal('calendars/primary/events?' + q, {}, false);
    gcache[day] = (r.items || []).filter(e => e.status !== 'cancelled');
  } catch(e) { gcache[day] = 'err'; }
  if (ui.tab === 'agenda' || ui.tab === 'hoje') render(false);
}
const endOf = (ini, min) => localDT(new Date(parseDT(ini).getTime() + min * 60000));
const evTime = (dt) => ({dateTime: dt + ':00', timeZone: TZ});

/* ================= notificações do Foco (web push) ================= */
const RESUMO_HORA = '08:30';
const ehIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const instalado = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSuportado = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
let swReg = null;
async function registrarSW(){ if (!('serviceWorker' in navigator)) return null; try { swReg = await navigator.serviceWorker.register('sw.js'); return swReg; } catch(e) { return null; } }
const b64u = s => { const p = '='.repeat((4 - s.length % 4) % 4); const b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...b].map(c => c.charCodeAt(0))); };
async function pushEstado(){
  if (!pushSuportado()) return ehIOS && !instalado() ? 'instalar' : 'sem-suporte';
  if (Notification.permission === 'denied') return 'negado';
  const reg = swReg || await registrarSW(); if (!reg) return 'sem-suporte';
  const sub = await reg.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'ativo' : 'inativo';
}
async function ativarPush(){
  if (!pushSuportado()) throw new Error(ehIOS && !instalado() ? 'Instale o Foco na tela de início primeiro.' : 'Este navegador não aceita notificações.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Permissão de notificação negada.');
  const reg = swReg || await registrarSW(); if (!reg) throw new Error('Não deu para preparar as notificações.');
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: b64u(CFG.vapidPublicKey)});
  const j = sub.toJSON(), id = (await crypto.subtle.digest('SHA-256', new TextEncoder().encode(j.endpoint))).slice(0, 12);
  const sid = [...new Uint8Array(id)].map(b => b.toString(16).padStart(2, '0')).join('');
  await fdb.doc(`users/${me.uid}/dados/push_subs`).set({[sid]: {endpoint: j.endpoint, keys: j.keys, ua: navigator.userAgent.slice(0, 120), em: Date.now()}}, {merge: true});
  try { localStorage.setItem('foco-push-sid', sid); } catch(e) {}
  await atualizarFilaPush(true);
}
async function desativarPush(){
  const reg = swReg || await registrarSW(); const sub = reg && await reg.pushManager.getSubscription();
  let sid = null; try { sid = localStorage.getItem('foco-push-sid'); } catch(e) {}
  if (sub) await sub.unsubscribe();
  if (sid) await fdb.doc(`users/${me.uid}/dados/push_subs`).update({[sid]: firebase.firestore.FieldValue.delete()}).catch(() => {});
}
function montarFila(){
  const out = [], ag = Date.now(), lim = ag + 8 * 864e5, a = antec(), prefs = S.prefs || {};
  const add = (id, quando, title, body, url) => { const t = quando.getTime(); if (t > ag - 10 * 60e3 && t < lim) out.push({id, quando: t, title, body, url}); };
  const antes = (dt, m) => new Date(parseDT(dt).getTime() - m * 60e3);
  if (prefs.pushRetornos !== false) ativos().filter(c => c.lembrete && c.lembrete.slice(11, 16) !== '23:59').forEach(c => add('r' + c.id + c.lembrete, antes(c.lembrete, a), 'Retorno: ' + c.nome, [P(c.produtoId).nome, c.etapa, c.fone].filter(Boolean).join(' · '), './#clientes'));
  if (prefs.pushVisitas !== false) atend.filter(x => x.status === 'ativo' && x.inicio).forEach(x => add('a' + x.id + x.inicio, antes(x.inicio, Math.max(a, 30)), x.titulo + (x.cliente ? ' · ' + x.cliente : ''), `Às ${x.inicio.slice(11, 16)}${x.local ? ' · ' + x.local : ''}`, './#agenda'));
  if (prefs.pushTarefas !== false) (S.tarefas || []).filter(x => x.hora && !x.feitaEm).forEach(x => add('t' + x.id + x.data + x.hora, antes(x.data + 'T' + x.hora, a), (x.tipo === 'compromisso' ? '' : 'Tarefa: ') + x.titulo, `Às ${x.hora}${x.local ? ' · ' + x.local : ''}`, './#agenda'));
  if (prefs.pushResumo !== false) for (let i = 0; i < 8; i++) {
    const dia = addDays(today(), i), ret = ativos().filter(c => c.lembrete && c.lembrete.slice(0, 10) === dia).length + (i === 0 ? ativos().filter(c => c.lembrete && c.lembrete.slice(0, 10) < dia).length : 0);
    const vis = atend.filter(x => x.status === 'ativo' && x.inicio && x.inicio.slice(0, 10) === dia).length, tar = (S.tarefas || []).filter(x => x.data === dia && !x.feitaEm).length;
    const partes = [ret && `${ret} ${ret === 1 ? 'retorno' : 'retornos'}`, vis && `${vis} ${vis === 1 ? 'visita' : 'visitas'}`, tar && `${tar} ${tar === 1 ? 'item na agenda' : 'itens na agenda'}`].filter(Boolean);
    if (partes.length) add('d' + dia, parseDT(dia + 'T' + RESUMO_HORA), 'Seu dia no Foco', 'Hoje: ' + partes.join(', ') + '.', './');
  }
  return out.sort((x, y) => x.quando - y.quando).slice(0, 200);
}
let filaTimer = null, filaSig = '';
async function atualizarFilaPush(forcar){
  if (!me || !fdb) return;
  let sid = null; try { sid = localStorage.getItem('foco-push-sid'); } catch(e) {}
  if (!sid && !forcar) return;
  const fila = montarFila(), sig = JSON.stringify(fila);
  if (sig === filaSig && !forcar) return; filaSig = sig;
  try { await fdb.doc(`users/${me.uid}/dados/push_fila`).set({itens: fila, tz: TZ, em: Date.now()}); } catch(e) {}
}
const agendarFila = () => { clearTimeout(filaTimer); filaTimer = setTimeout(() => atualizarFilaPush(false), 1500); };
async function blocoPush(){
  const box = $('#pushBox'); if (!box) return;
  const st = await pushEstado(), prefs = S.prefs || {};
  const tipos = [['pushResumo', `Resumo do dia às ${RESUMO_HORA}`], ['pushRetornos', 'Retornos de clientes com horário'], ['pushVisitas', 'Visitas e atendimentos'], ['pushTarefas', 'Compromissos e tarefas com horário']];
  box.innerHTML = `<div class="sec-row" style="align-items:flex-start;gap:12px"><div><b style="font-weight:500">Notificações do Foco</b><div class="small muted">${({ativo:'Ativas neste aparelho', inativo:'Avisos com o ícone do Foco, mesmo com o app fechado', negado:'Bloqueadas nos ajustes do celular. Libere em Ajustes → Notificações → Foco.', instalar:'No iPhone, primeiro adicione o Foco à tela de início pelo Safari (Compartilhar → Adicionar à Tela de Início) e abra por lá.', 'sem-suporte':'Este navegador não aceita notificações.'})[st]}</div></div>
    ${st === 'ativo' ? '<button type="button" class="mini" data-act="pushOff">Desativar</button>' : st === 'inativo' ? '<button type="button" class="mini" data-act="pushOn">Ativar</button>' : ''}</div>
    ${st === 'ativo' ? `<div class="list" style="margin-top:6px">${tipos.map(([k, l]) => `<div class="switch"><span class="small">${l}</span><button type="button" class="sw${prefs[k] !== false ? ' on' : ''}" data-act="pushTipo" data-v="${k}" role="switch" aria-checked="${prefs[k] !== false}"></button></div>`).join('')}</div>
      <button type="button" class="link small" data-act="pushTeste" style="justify-self:start;margin-top:4px">Enviar um aviso de teste</button>` : ''}`;
}


/* ================= MODO TREINO ================= */
// "Supino reto 4x10 40kg" → {nome, series, reps, kg}
// "Supino 4x10 40kg" → {nome:'Supino', series:4, reps:10, kg:40}. Aceita "4x10-12", "3x30s", "4x10 - 40 kg".
const METS = [[/corrida|correr|trote|jogging/i, 7.0], [/caminhada|caminhar/i, 3.5], [/bike|bicicleta|spinning|cicl/i, 7.0], [/nata[çc][ãa]o|nadar/i, 6.0], [/calistenia/i, 5.0], [/strong|hiit|funcional|crossfit|aula|circuito/i, 8.0], [/alongamento|mobilidade|yoga|pilates/i, 2.5], [/el[ií]ptico|escada|remo erg/i, 6.0]];
const metPorNome = n => { const l = String(n || ''); const m = METS.find(([re]) => re.test(l)); let v = m ? m[1] : 5.0; if (/leve/i.test(l)) v = Math.max(2.5, v - 1); if (/intens|forte|tiro/i.test(l)) v += 1.5; return v; };
function parseEx(txt){
  const tt = String(txt || '').trim();
  const tm = tt.match(/(\d{1,3})\s*(?:min|minutos)\b/i);
  if (tm && !/\d+\s*[xX×]\s*\d+/.test(tt)) { const nome = tt.replace(tm[0], ' ').replace(/[·•|:]+|(^|\s)[-–]+(?=\s|$)/g, ' ').replace(/\s{2,}/g, ' ').trim() || 'Atividade';
    return {nome, tipo: 'tempo', min: Math.min(240, +tm[1] || 20), met: metPorNome(tt), series: 1, reps: +tm[1], kg: 0, faixa: '', descanso: 0}; }
  const t = tt; let series = 3, reps = 12, kg = 0, resto = t, faixa = '', descanso = 0;
  const dsc = resto.match(/(?:descanso\s*)?(\d{2,3})\s*(?:s|seg|segs|segundos)\b/i);   // descanso do exercício: "120s"
  if (dsc && +dsc[1] >= 10 && +dsc[1] <= 300) { descanso = +dsc[1]; resto = resto.replace(dsc[0], ' '); }
  const k = resto.match(/(\d+(?:[.,]\d+)?)\s*kg\b/i);                     // a carga sai primeiro, para não virar "faixa de repetições"
  if (k) { kg = parseFloat(k[1].replace(',', '.')); resto = resto.replace(k[0], ' '); }
  const m = resto.match(/(\d+)\s*[xX×]\s*(\d+)(?:\s*(?:-|–|a)\s*(\d+))?(?:\s*(?:s|seg|segs|min)\b)?/);
  if (m) { series = Math.min(12, +m[1] || 3); reps = Math.min(100, +m[2] || 12); if (m[3] && +m[3] > reps) { faixa = reps + '–' + m[3]; reps = Math.min(100, +m[3]); } resto = resto.replace(m[0], ' '); }
  const nome = resto.replace(/[·•|]+|(^|\s)[-–]+(?=\s|$)/g, ' ').replace(/\s{2,}/g, ' ').trim() || t;
  return {nome, series, reps, kg, faixa, descanso};
}
const SKEY = 'foco-sessao';
let sessao = null, sessTick = null, wakeLock = null, audioCtx = null;
function salvarSessao(){ try { if (sessao) localStorage.setItem(SKEY, JSON.stringify(sessao)); else localStorage.removeItem(SKEY); } catch(e) {} }
function carregarSessao(){ try { const v = JSON.parse(localStorage.getItem(SKEY) || 'null'); if (v && Date.now() - v.inicio < 12 * 3600e3) return v; } catch(e) {} return null; }
const agoraMs = () => Date.now();
const tempoAtivo = x => Math.max(0, (x.fimEm || agoraMs()) - x.inicio - x.pausaTotal - (x.pausadoEm ? agoraMs() - x.pausadoEm : 0));
const mmss = ms => { const t = Math.max(0, Math.round(ms / 1000)), h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), sec = t % 60; return (h ? h + ':' + pad(m) : m) + ':' + pad(sec); };
const pesoAtual = () => { const p = pesoSorted(); return p.length ? +p[p.length - 1].kg : null; };
const MET = {leve: 3.5, moderado: 5.0, intenso: 6.0};
function kcalSessao(x, kg, int){
  kg = kg || 75; const ativo = tempoAtivo(x), tempos = x.exs.filter(e => e.tipo === 'tempo');
  const feitos = tempos.filter(e => e.series[0].feita), minFeitos = feitos.reduce((a, e) => a + (+e.series[0].reps || 0), 0);
  const correndo = tempos.find(e => e.cronoAte && !e.series[0].feita), msCrono = correndo ? Math.max(0, Math.min((+correndo.series[0].reps || 0) * 60000, (correndo.cronoMs || 0) - Math.max(0, correndo.cronoAte - agoraMs()))) : 0;
  const soTempo = tempos.length === x.exs.length;
  if (soTempo && !feitos.length) return Math.round((tempos[0] ? tempos[0].met : 5) * kg * ativo / 3600e3);
  const msMusc = soTempo ? 0 : Math.max(0, ativo - minFeitos * 60000 - msCrono);
  return Math.round(MET[int || 'moderado'] * kg * msMusc / 3600e3 + feitos.reduce((a, e) => a + e.met * kg * (+e.series[0].reps || 0) / 60, 0) + (correndo ? correndo.met * kg * msCrono / 3600e3 : 0));
}
const kcalTreino = (ms, kg, int) => Math.round(MET[int || 'moderado'] * (kg || 75) * ms / 3600e3);
const totSeries = x => x.exs.reduce((a, e) => a + e.series.length, 0);
const feitasSeries = x => x.exs.reduce((a, e) => a + e.series.filter(z => z.feita).length, 0);
const volume = x => Math.round(x.exs.reduce((a, e) => a + e.series.filter(z => z.feita).reduce((b, z) => b + (+z.kg || 0) * (+z.reps || 0), 0), 0));

function iniciarTreino(rotinaId){
  const r0 = find(S.treinos.rotinas, rotinaId); if (!r0) return;
  const r = Object.assign({}, r0, {exercicios: exerciciosDoDia(r0, today())});
  if (!(r.exercicios || []).length) return toast('Cadastre os exercícios da rotina primeiro.', true);
  const ult = [...S.treinos.feitos].reverse().find(f => f.rotinaId === r.id && f.exs);
  sessao = {rotinaId: r.id, nome: r.nome, notas: r.notas || '', descanso: r.descanso || 60, inicio: agoraMs(), pausaTotal: 0, pausadoEm: null, descansoAte: null, descansoDe: null, foco: 0,
    exs: r.exercicios.map((txt, i) => { const p = parseEx(txt), prev = ult && ult.exs[i] && ult.exs[i].nome === p.nome ? ult.exs[i] : null;
      if (p.tipo === 'tempo') return {nome: p.nome, tipo: 'tempo', min: p.min, met: p.met, series: [{reps: p.min, kg: 0, feita: false}]};
      return {nome: p.nome, faixa: p.faixa, descanso: p.descanso, series: [...Array(p.series)].map((_, j) => ({reps: prev && prev.series[j] ? prev.series[j].reps : p.reps, kg: prev && prev.series[j] && prev.series[j].kg ? prev.series[j].kg : p.kg, feita: false}))}; })};
  salvarSessao(); abrirSessao();
}
async function pedirTelaLigada(){ try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => wakeLock = null); } } catch(e) {} }
function soltarTela(){ try { wakeLock && wakeLock.release(); } catch(e) {} wakeLock = null; }
function bip(){
  try { if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    [0, .22, .44].forEach((t, i) => { const o = audioCtx.createOscillator(), g = audioCtx.createGain(); o.frequency.value = i === 2 ? 1320 : 880; o.connect(g); g.connect(audioCtx.destination);
      g.gain.setValueAtTime(.0001, audioCtx.currentTime + t); g.gain.exponentialRampToValueAtTime(.25, audioCtx.currentTime + t + .02); g.gain.exponentialRampToValueAtTime(.0001, audioCtx.currentTime + t + .18);
      o.start(audioCtx.currentTime + t); o.stop(audioCtx.currentTime + t + .2); }); } catch(e) {}
  try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch(e) {}
}
function abrirSessao(){
  let w = $('#treinoWrap');
  if (!w) { w = document.createElement('div'); w.id = 'treinoWrap'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-label', 'Treino em andamento'); document.body.appendChild(w); }
  w.hidden = false; document.body.classList.add('em-treino'); pedirTelaLigada(); carregarBiblioteca();
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  renderSessao(true);
  clearInterval(sessTick); sessTick = setInterval(tickSessao, 250);
}
function carregarBiblioteca(){ if (window.Biblioteca && !Biblioteca.pronta()) Biblioteca.carregar().then(ok => { const a = document.activeElement; if (ok && sessao && !$('#treinoWrap')?.hidden && !(a && /INPUT|SELECT|TEXTAREA/.test(a.tagName))) renderSessao(); }); }
function fecharSessao(){ clearInterval(sessTick); soltarTela(); const w = $('#treinoWrap'); if (w) { w.classList.add('saindo'); setTimeout(() => { w.hidden = true; w.classList.remove('saindo'); w.innerHTML = ''; }, RM.matches ? 0 : 320); } document.body.classList.remove('em-treino'); }
function tickSessao(){
  if (!sessao) return;
  const el = $('#tsTempo'); if (el) el.textContent = mmss(tempoAtivo(sessao));
  const kc = $('#tsKcal'); if (kc) kc.textContent = fmt(kcalSessao(sessao, pesoAtual(), sessao.int));
  sessao.exs.forEach((e, i) => { if (e.tipo !== 'tempo' || !e.cronoAte || e.series[0].feita) return;
    const rest = e.cronoAte - agoraMs(), el = $('#tsCr' + i); if (el) el.textContent = mmss(rest);
    const bar = $('#tsCrB' + i); if (bar) bar.style.transform = `scaleX(${clamp(1 - rest / Math.max(1, e.cronoMs))})`;
    if (rest <= 0) { e.series[0].feita = true; e.cronoAte = null; salvarSessao(); bip(); renderSessao(); toast(e.nome + ' concluída'); } });
  if (sessao.descansoAte && !sessao.pausadoEm) {
    const rest = sessao.descansoAte - agoraMs(), tot = (sessao.descansoDur || sessao.descanso) * 1000;
    const t = $('#tsRest'), ring = $('#tsRestRing');
    if (t) t.textContent = mmss(rest);
    if (ring) { const C = +ring.dataset.c; ring.style.strokeDashoffset = C * (1 - clamp(rest / Math.max(tot, 1))); }
    if (rest <= 0) { sessao.descansoAte = null; salvarSessao(); bip(); renderSessao(); toast('Descanso terminado. Próxima série!'); }
  }
}
function proximaPendente(x){ for (let i = 0; i < x.exs.length; i++) { const j = x.exs[i].series.findIndex(z => !z.feita); if (j >= 0) return [i, j]; } return null; }
function renderSessao(entrando){
  const w = $('#treinoWrap'); if (!w || !sessao) return;
  const x = sessao, tot = totSeries(x), fe = feitasSeries(x), pend = proximaPendente(x), pc = tot ? fe / tot : 0;
  const R = 34, C = 2 * Math.PI * R;
  const descansando = !!x.descansoAte;
  const restR = 92, restC = 2 * Math.PI * restR;
  w.innerHTML = `<div class="ts${entrando ? ' entra' : ''}">
    <header class="ts-head"><button class="round ghost" data-act="tsMin" aria-label="Minimizar treino">${ic('chev','s')}</button>
      <div class="ts-tit"><span class="small muted">${x.pausadoEm ? 'Pausado' : 'Treinando'}</span><b>${esc(x.nome)}</b></div>
      <button class="mini" data-act="tsFinalizar">Finalizar</button></header>
    ${x.notas ? `<details class="ts-notas"><summary>Orientações deste treino</summary><p>${esc(x.notas).replace(/\n/g, '<br>')}</p></details>` : ''}
    <section class="ts-stats">
      <div class="ts-ring"><svg width="84" height="84"><circle cx="42" cy="42" r="${R}" class="trk" stroke-width="8" fill="none"/><circle cx="42" cy="42" r="${R}" stroke="var(--ok)" stroke-width="8" fill="none" stroke-linecap="round" stroke-dasharray="${C}" style="stroke-dashoffset:${C * (1 - pc)};transition:stroke-dashoffset .6s var(--ease);transform:rotate(-90deg);transform-origin:center"/></svg><span class="num"><b>${fe}</b>/${tot}</span></div>
      <div class="ts-num"><span class="lbl">Tempo</span><b class="num" id="tsTempo">${mmss(tempoAtivo(x))}</b></div>
      <div class="ts-num"><span class="lbl">kcal</span><b class="num" id="tsKcal">${fmt(kcalSessao(x, pesoAtual(), x.int))}</b></div>
    </section>
    <div class="ts-ctrl"><button class="btn sec" data-act="tsPausa">${x.pausadoEm ? ic('chev','s') + 'Continuar' : '<span class="pz"></span>Pausar'}</button>
      <label class="ts-desc">Descanso<select class="inp" id="tsDescSel" data-change="tsDesc">${[30,45,60,75,90,120,150,180].map(v => `<option value="${v}"${v === x.descanso ? ' selected' : ''}>${v < 60 ? v + ' s' : (v / 60 | 0) + (v % 60 ? ':' + pad(v % 60) : '') + ' min'}</option>`).join('')}</select></label></div>
    ${descansando ? `<section class="ts-rest" aria-live="polite"><svg width="210" height="210" viewBox="0 0 210 210"><circle cx="105" cy="105" r="${restR}" class="trk" stroke-width="12" fill="none"/><circle id="tsRestRing" data-c="${restC}" cx="105" cy="105" r="${restR}" stroke="var(--accent)" stroke-width="12" fill="none" stroke-linecap="round" stroke-dasharray="${restC}" style="transform:rotate(-90deg);transform-origin:center;transition:stroke-dashoffset .25s linear"/></svg>
      <div class="ts-rest-c"><span class="small muted">Descanso</span><b class="num" id="tsRest">${mmss(x.descansoAte - agoraMs())}</b>${pend ? `<span class="small muted">Próxima: ${esc(x.exs[pend[0]].nome)} · série ${pend[1] + 1}</span>` : ''}</div>
      <div class="btnrow ts-rest-b"><button class="mini" data-act="tsMais">+15 s</button><button class="mini" data-act="tsPular">Pular descanso</button></div></section>` : ''}
    <section class="ts-list">${x.exs.map((e, i) => { const ok = e.series.every(z => z.feita), atual = pend && pend[0] === i;
      return `<div class="ts-ex${ok ? ' ok' : ''}${atual ? ' atual' : ''}" id="tsEx${i}"><div class="ts-ex-h"><span class="ts-n num">${ok ? ic('check','s') : i + 1}</span><b>${esc(e.nome)}${e.faixa || e.descanso ? `<span class="small muted" style="display:block;font-weight:500">${[e.faixa && 'meta ' + e.faixa + ' rep', e.descanso && 'descanso ' + e.descanso + ' s'].filter(Boolean).join(' · ')}</span>` : ''}</b><span class="small muted num">${e.series.filter(z => z.feita).length}/${e.series.length}</span></div>
        ${e.tipo !== 'tempo' && window.Biblioteca ? Biblioteca.miniHTML(e.nome, `data-act="tsComoFazer" data-v="${i}"`) : ''}
        ${e.tipo === 'tempo' ? (z => `<div class="ts-tempo"><div class="ts-set${z.feita ? ' feita' : ''}"><span class="small muted">Duração</span>
            <label><input class="inp num" type="number" inputmode="numeric" min="1" value="${z.reps}" data-tsk="${i}.0.reps" aria-label="Minutos"><span>min</span></label>
            ${z.feita ? '<span class="small up" style="font-weight:600">feita</span>' : e.cronoAte ? `<b class="num" id="tsCr${i}">${mmss(e.cronoAte - agoraMs())}</b>` : `<button class="mini" data-act="tsCrono" data-v="${i}">${ic('clock','s')}Iniciar</button>`}
            <button class="check${z.feita ? ' on' : ''}" data-act="tsSerie" data-v="${i}.0" aria-label="Concluir ${esc(e.nome)}"><svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg></button></div>
            ${e.cronoAte && !z.feita ? `<div class="hbar" style="margin:4px 8px 0"><i id="tsCrB${i}" style="transform:scaleX(0);transition:transform .25s linear"></i></div><div class="btnrow" style="gap:6px;margin-top:6px"><button class="link small" data-act="tsCronoStop" data-v="${i}">Parar cronômetro</button></div>` : ''}</div>`)(e.series[0]) : `
        <div class="ts-sets">${e.series.map((z, j) => `<div class="ts-set${z.feita ? ' feita' : ''}${atual && pend[1] === j ? ' prox' : ''}"><span class="small muted">Série ${j + 1}</span>
          <label><input class="inp num" type="number" inputmode="decimal" min="0" step="0.5" value="${z.kg || ''}" placeholder="kg" data-tsk="${i}.${j}.kg" aria-label="Carga em kg"><span>kg</span></label>
          <label><input class="inp num" type="number" inputmode="numeric" min="0" value="${z.reps}" data-tsk="${i}.${j}.reps" aria-label="Repetições"><span>rep</span></label>
          <button class="check${z.feita ? ' on' : ''}" data-act="tsSerie" data-v="${i}.${j}" aria-label="Concluir série ${j + 1} de ${esc(e.nome)}"><svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg></button></div>`).join('')}
          <div class="btnrow" style="gap:6px"><button class="link small" data-act="tsAddSerie" data-v="${i}">+ série</button>${e.series.length > 1 ? `<button class="link small" data-act="tsRemSerie" data-v="${i}" style="color:var(--fg2)">− série</button>` : ''}<button class="link small" data-act="tsTrocarBib" data-v="${i}" style="margin-left:auto">Biblioteca</button><button class="link small" data-act="tsTrocar" data-v="${i}">Trocar exercício</button></div></div>`}</div>`; }).join('')}
      ${!pend ? `<div class="ts-fim"><b>Todas as séries concluídas</b><button class="btn pri wide" data-act="tsFinalizar">Finalizar treino</button></div>` : ''}</section>
  </div>`;
  w.querySelectorAll('[data-tsk]').forEach(inp => inp.addEventListener('input', () => { const [i, j, k] = inp.dataset.tsk.split('.'); sessao.exs[+i].series[+j][k] = Math.max(0, parseFloat(inp.value.replace(',', '.')) || 0); salvarSessao(); }));
  if (entrando && pend) setTimeout(() => { const el = $('#tsEx' + pend[0]); if (el) el.scrollIntoView({block: 'center', behavior: RM.matches ? 'auto' : 'smooth'}); }, 350);
}
function telaResumo(){
  const x = sessao, ms = tempoAtivo(x), kg = pesoAtual(), int = x.int || 'moderado';
  const w = $('#treinoWrap');
  w.innerHTML = `<div class="ts ts-resumo entra">
    <div class="ts-trofeu">${ic('check')}</div><h2>Treino concluído</h2><p class="muted" style="margin:0">${esc(x.nome)}</p>
    <div class="ts-kcal"><b class="num" id="trKcal">${fmt(kcalSessao(x, kg, int))}</b><span>kcal estimadas</span></div>
    <div class="grid2" style="width:100%"><div class="card kpi"><span class="lbl">Duração</span><span class="val num">${mmss(ms)}</span></div>
      <div class="card kpi"><span class="lbl">Séries</span><span class="val num">${feitasSeries(x)}<small>/${totSeries(x)}</small></span></div>
      <div class="card kpi"><span class="lbl">Volume</span><span class="val num">${fmt(volume(x))}<small>kg</small></span></div>
      <div class="card kpi"><span class="lbl">Exercícios</span><span class="val num">${x.exs.filter(e => e.series.some(z => z.feita)).length}<small>/${x.exs.length}</small></span></div></div>
    <div class="field" style="width:100%"><label>Como foi a intensidade?</label>${seg('tsInt', [['leve','Leve'],['moderado','Moderada'],['intenso','Intensa']], int)}</div>
    ${kg ? '' : `<div class="field" style="width:100%"><label for="trPeso">Seu peso (kg) para o cálculo</label><input class="inp num" id="trPeso" type="number" inputmode="decimal" placeholder="75" data-change="trPeso"></div>`}
    <p class="small muted" style="margin:0">Estimativa pelo método MET: intensidade × ${kg ? fmt(kg, 1) + ' kg (seu último peso)' : 'seu peso'} × tempo ativo, sem contar pausas. O gasto real varia com o ritmo e o descanso entre séries.</p>
    <button class="btn pri wide" data-act="tsSalvar">Salvar treino</button>
    <button class="btn sec wide" data-act="tsVoltar">Voltar ao treino</button>
    <button class="link small" data-act="tsDescartar" style="color:var(--err)">Descartar sem salvar</button>
  </div>`;
  w.querySelectorAll('.seg').forEach(placeThumb);
  const k = $('#trKcal'); if (k && !RM.matches) countUp(k, 0, kcalSessao(x, kg, int), 0);
}
const ACT_TREINO = {
  iniciarTreino: el => iniciarTreino(el.dataset.id),
  retomarTreino: () => abrirSessao(),
  tsMin: () => { fecharSessao(); render(false); },
  tsPausa: () => { const x = sessao; if (x.pausadoEm) { const d = agoraMs() - x.pausadoEm; x.pausaTotal += d; if (x.descansoAte) x.descansoAte += d; x.pausadoEm = null; pedirTelaLigada(); } else { x.pausadoEm = agoraMs(); } salvarSessao(); renderSessao(); },
  tsSerie: el => {
    const [i, j] = el.dataset.v.split('.').map(Number), z = sessao.exs[i].series[j];
    z.feita = !z.feita; z.em = z.feita ? agoraMs() : null;
    if (z.feita) { el.classList.add('on', 'pop'); if (sessao.exs[i].tipo === 'tempo') { sessao.exs[i].cronoAte = null; sessao.descansoAte = null; } else if (proximaPendente(sessao)) { sessao.descansoDur = sessao.exs[i].descanso || sessao.descanso; sessao.descansoAte = agoraMs() + sessao.descansoDur * 1000; } else sessao.descansoAte = null; }
    else sessao.descansoAte = null;
    if (sessao.pausadoEm) { sessao.pausaTotal += agoraMs() - sessao.pausadoEm; sessao.pausadoEm = null; }
    salvarSessao(); setTimeout(() => { renderSessao(); const p = proximaPendente(sessao); if (p && sessao.exs[p[0]].series[p[1]] && p[1] === 0) { const e = $('#tsEx' + p[0]); e && e.scrollIntoView({block: 'center', behavior: RM.matches ? 'auto' : 'smooth'}); } }, RM.matches ? 0 : 260);
  },
  tsCrono: el => { const e = sessao.exs[+el.dataset.v]; e.cronoMs = (+e.series[0].reps || e.min || 20) * 60000; e.cronoAte = agoraMs() + e.cronoMs; sessao.descansoAte = null; if (sessao.pausadoEm) { sessao.pausaTotal += agoraMs() - sessao.pausadoEm; sessao.pausadoEm = null; } salvarSessao(); renderSessao(); },
  tsCronoStop: el => { const e = sessao.exs[+el.dataset.v], feito = Math.max(0, (e.cronoMs || 0) - Math.max(0, e.cronoAte - agoraMs())); e.series[0].reps = Math.max(1, Math.round(feito / 60000)); e.series[0].feita = true; e.cronoAte = null; salvarSessao(); renderSessao(); toast(`${e.nome}: ${e.series[0].reps} min registrados`); },
  tsComoFazer: el => { const e = sessao.exs[+el.dataset.v]; Biblioteca.verPorNome(e.nome, () => renderSessao()); },
  tsTrocarBib: el => { const e = sessao.exs[+el.dataset.v]; Biblioteca.abrir({busca: e.nome, aoEscolher: nome => { if (nome !== e.nome) { e.trocadoDe = e.trocadoDe || e.nome; e.nome = nome; salvarSessao(); toast('Exercício trocado neste treino'); } renderSessao(); }}); },
  bxAbrir: () => Biblioteca.abrir(),
  rotBib: () => Biblioteca.abrir({aoEscolher: nome => { const t = $('#rEx'); if (t) { t.value = (t.value.trim() ? t.value.trim() + '\n' : '') + nome + ' 3x12'; } }}),
  tsTrocar: el => { const i = +el.dataset.v, e = sessao.exs[i], h = $('#tsEx' + i).querySelector('.ts-ex-h b'); if (!h || h.querySelector('input')) return;
    h.innerHTML = `<input class="inp" id="tsNovoNome" value="${esc(e.nome)}" style="height:38px" aria-label="Novo exercício"><span class="small muted" style="display:block;font-weight:500;margin-top:4px">Troca só neste treino. Toque fora para confirmar.</span>`;
    const inp = $('#tsNovoNome'); inp.focus(); inp.select();
    const ok = () => { const v = inp.value.trim(); if (v && v !== e.nome) { e.trocadoDe = e.trocadoDe || e.nome; e.nome = v; salvarSessao(); toast('Exercício trocado neste treino'); } renderSessao(); };
    inp.addEventListener('blur', ok, {once: true}); inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') inp.blur(); }); },
  tsMais: () => { sessao.descansoAte += 15000; salvarSessao(); tickSessao(); },
  tsPular: () => { sessao.descansoAte = null; salvarSessao(); renderSessao(); },
  tsAddSerie: el => { if (sessao.exs[+el.dataset.v].tipo === 'tempo') return; const e = sessao.exs[+el.dataset.v], l = e.series[e.series.length - 1] || {reps: 12, kg: 0}; e.series.push({reps: l.reps, kg: l.kg, feita: false}); salvarSessao(); renderSessao(); },
  tsRemSerie: el => { const e = sessao.exs[+el.dataset.v]; if (e.series.length > 1) e.series.pop(); salvarSessao(); renderSessao(); },
  tsFinalizar: () => { if (!feitasSeries(sessao)) return toast('Conclua pelo menos uma série ou descarte o treino.', true); sessao.fimEm = agoraMs(); if (sessao.pausadoEm) { sessao.pausaTotal += sessao.fimEm - sessao.pausadoEm; sessao.pausadoEm = null; } sessao.descansoAte = null; salvarSessao(); telaResumo(); },
  tsVoltar: () => { delete sessao.fimEm; salvarSessao(); renderSessao(true); },
  tsInt: el => { sessao.int = el.dataset.v; el.parentNode.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === el)); placeThumb(el.parentNode); const k = $('#trKcal'); if (k) k.textContent = fmt(kcalSessao(sessao, pesoAtual() || num('trPeso'), sessao.int)); },
  tsSalvar: () => {
    if (!sessao) return;
    const x = sessao, ms = tempoAtivo(x), kg = pesoAtual() || num('trPeso') || 75;
    const reg = {data: ymd(new Date(x.inicio)), rotinas: [x.rotinaId], rotinaId: x.rotinaId, nome: x.nome, inicio: x.inicio, duracao: Math.round(ms / 1000), series: feitasSeries(x), seriesTotal: totSeries(x),
      volume: volume(x), int: x.int || 'moderado', pesoCalc: kg, kcal: kcalSessao(x, kg, x.int), exs: x.exs.map(e => ({nome: e.nome, series: e.series.map(z => ({reps: z.reps, kg: z.kg, feita: z.feita}))}))};
    S.treinos.feitos.push(reg);
    const r = find(S.treinos.rotinas, x.rotinaId); if (r) { r.descanso = x.descanso; r.exercicios = x.exs.map((e, i) => { const s0 = e.series[0] || {}; return `${e.nome} ${e.series.length}x${s0.reps || 12}${s0.kg ? ' ' + String(s0.kg).replace('.', ',') + 'kg' : ''}`; }); }
    if (S.treinos.feitos.length > 800) S.treinos.feitos = S.treinos.feitos.slice(-800);
    sessao = null; salvarSessao(); save('treinos'); fecharSessao(); render(false); toast(`Treino salvo · ${fmt(reg.kcal)} kcal`);
  },
  tsDescartar: () => { if ($('#tsCfm')) { sessao = null; salvarSessao(); fecharSessao(); render(false); toast('Treino descartado'); return; }
    const b = document.querySelector('[data-act=tsDescartar]'); b.insertAdjacentHTML('afterend', '<div class="confirm" id="tsCfm" style="width:100%"><b>Descartar este treino? Nada será salvo.</b><div class="btnrow"><button class="btn sec" data-act="tsCfmNo">Manter</button><button class="btn dan" data-act="tsDescartar">Descartar</button></div></div>'); },
  tsCfmNo: () => { const c = $('#tsCfm'); c && c.remove(); },
  delTreinoFeito: el => { if (!confirm('Apagar este treino registrado? Isso não pode ser desfeito.')) return; S.treinos.feitos = S.treinos.feitos.filter(f => String(f.inicio || f.data) !== el.dataset.v); save('treinos'); render(false); toast('Registro apagado'); },
  abrirDia: el => sheetDiaTreino(el.dataset.v),
  diaSalvar: el => { const dia = el.dataset.v, sempre = $('#dSempre').classList.contains('on'); let n = 0;
    document.querySelectorAll('#sheetBody textarea[data-rot]').forEach(ta => { const r = find(S.treinos.rotinas, ta.dataset.rot); if (!r) return;
      const ex = ta.value.split('\n').map(x => x.trim()).filter(Boolean), igual = ex.join('\n') === (r.exercicios || []).join('\n');
      if (sempre) { r.exercicios = ex; setAjuste(dia, x => { if (x.ex) delete x.ex[r.id]; }); n++; }
      else setAjuste(dia, x => { x.ex = x.ex || {}; if (igual) delete x.ex[r.id]; else { x.ex[r.id] = ex; n++; } }); });
    save('treinos'); closeSheet(); render(false); toast(sempre ? 'Rotina atualizada' : n ? 'Treino deste dia alterado' : 'Sem mudanças'); },
  diaRestaurar: el => { const dia = el.dataset.v; if (S.treinos.ajustes) delete S.treinos.ajustes[dia]; save('treinos'); closeSheet(); render(false); toast('Treino programado restaurado'); },
  diaTreino: el => { const d = el.dataset.v; if (d > today()) return; closeSheet(); if (treinoFeito(d)) {
    const completos = S.treinos.feitos.filter(f => f.data === d && (f.duracao || f.series));
    if (completos.length && !confirm(`Desmarcar ${ddmm(d)} apaga ${completos.length > 1 ? 'os treinos registrados' : 'o treino registrado'} nesse dia (séries, tempo e calorias). Continuar?`)) return;
    S.treinos.feitos = S.treinos.feitos.filter(f => f.data !== d); toast('Treino desmarcado em ' + ddmm(d)); } else { S.treinos.feitos.push({data: d, rotinas: rotinasDe(d).map(r => r.id)}); toast('Treino marcado em ' + ddmm(d)); } save('treinos'); render(false); },
};
document.addEventListener('visibilitychange', () => { if (!document.hidden && sessao && !$('#treinoWrap')?.hidden) { pedirTelaLigada(); tickSessao(); } });


/* ================= importar treino de arquivo ================= */
const carregarScript = (src) => new Promise((ok, err) => { if (document.querySelector(`script[src="${src}"]`)) return ok(); const el = document.createElement('script'); el.src = src; el.onload = ok; el.onerror = () => err(new Error('Não deu para carregar o leitor de arquivos. Verifique a internet.')); document.head.appendChild(el); });
const PDFJS = 'vendor/pdf.min.js', PDFJS_W = new URL('vendor/pdf.worker.min.js', location.href).href;   // pdf.js 3.11.174 hospedado junto do app
const TESS = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
async function textoDoArquivo(file, status){
  const nome = (file.name || '').toLowerCase(), tipo = file.type || '';
  if (tipo === 'application/pdf' || nome.endsWith('.pdf')) {
    status('Lendo o PDF…'); await carregarScript(PDFJS); pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_W;
    const pdf = await pdfjsLib.getDocument({data: await file.arrayBuffer()}).promise; let out = '';
    for (let p = 1; p <= Math.min(pdf.numPages, 30); p++) {
      const pg = await pdf.getPage(p), tc = await pg.getTextContent(), linhas = new Map();
      tc.items.forEach(it => { if (!it.str.trim()) return; const y = Math.round(it.transform[5] / 3); const l = linhas.get(y) || []; l.push([it.transform[4], it.str, it.width || 0]); linhas.set(y, l); });
      [...linhas.entries()].sort((a, b) => b[0] - a[0]).forEach(([, l]) => { l.sort((a, b) => a[0] - b[0]); let ln = '', fim = null;
        l.forEach(([x, t, w]) => { const gap = fim == null ? 0 : x - fim; ln += fim == null ? t : (gap > 12 ? '    ' : gap > 1.5 ? ' ' : '') + t; fim = x + w; }); out += ln + '\n'; });
      out += '\n';
    }
    if (out.replace(/\s/g, '').length > 30) return out;
    status('O PDF parece ser uma imagem. Lendo como foto…');
    const pg = await pdf.getPage(1), vp = pg.getViewport({scale: 2}), cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height;
    await pg.render({canvasContext: cv.getContext('2d'), viewport: vp}).promise;
    return lerFoto(cv, status);
  }
  if (tipo.startsWith('image/') || /\.(jpe?g|png|heic|webp)$/.test(nome)) return lerFoto(file, status);
  status('Lendo o arquivo…'); return file.text();
}
async function lerFoto(img, status){
  status('Lendo a foto (na primeira vez demora um pouco)…'); await carregarScript(TESS);
  const r = await Tesseract.recognize(img, 'por', {logger: m => { if (m.status === 'recognizing text') status(`Lendo a foto… ${Math.round(m.progress * 100)}%`); }});
  return r.data.text;
}
const DIAS_RE = [['domingo',0],['segunda',1],['terça',2],['terca',2],['quarta',3],['quinta',4],['sexta',5],['sábado',6],['sabado',6]];
function interpretarTreino(txt){
  const brutas = String(txt || '').replace(/\r/g, '').replace(/\t/g, '   ').split('\n').map(l => l.trim()).filter(Boolean);
  const linhas = brutas.map(l => l.replace(/ +/g, ' '));
  const blocos = []; let atual = null, secaoGeral = false; const geral = [];
  const novo = (nome, dias) => { atual = {nome, dias, ex: [], descanso: 0, notas: []}; blocos.push(atual); secaoGeral = false; };
  const addNota = (arr, t) => { const limpo = t.replace(/^[•\-–*]\s*/, '').trim(), ult = arr[arr.length - 1]; if (ult && !/^[•\-–*]/.test(t) && !/[.!?:;]$/.test(ult)) arr[arr.length - 1] = ult + ' ' + limpo; else arr.push(/^[•\-–*]/.test(t) ? '• ' + limpo : limpo); };
  const reSeries = /(\d{1,2})\s*(?:x|×|X|\*)\s*(\d{1,3}(?:\s*(?:a|-|–|\/)\s*\d{1,3}(?!\s*kg|[.,]\d))?|falha|max|máx)/i;
  const reSeries2 = /(\d{1,2})\s*s[ée]ries?\s*(?:de|x)?\s*(\d{1,3}(?:\s*(?:a|-|–|\/)\s*\d{1,3})?)\s*(?:repeti[çc][õo]es|reps?)\b/i;
  for (const [ix, l0] of linhas.entries()) {
    const bruta = brutas[ix];
    if (/p[áa]gina\s*\d+\s*$/i.test(l0) || /^exerc[ií]cio\s{1,}s[ée]ries/i.test(l0)) continue;          // rodapé e cabeçalho de tabela
    if (/^(diretrizes|observa[çc][õo]es|orienta[çc][õo]es|recomenda[çc][õo]es|dicas|importante)\b/i.test(l0) && l0.length < 70) { secaoGeral = true; geral.push('', l0.toUpperCase()); continue; }
    if (/^objetivo\s*:/i.test(l0)) { geral.unshift(l0); continue; }
    if (secaoGeral) { addNota(geral, l0); continue; }
    if (!atual && geral.length && /^objetivo/i.test(geral[0]) && !/^divis/i.test(l0) && !/\S\s{3,}\S/.test(bruta)) { geral[0] += ' ' + l0; continue; }
    const l = l0.replace(/^[\d]{1,2}\s*[.)\-–]\s*/, '').replace(/^[•\-–*]\s*/, '');
    const low = l.toLowerCase();
    const desc = low.match(/descanso[^0-9]{0,12}(\d{1,3})\s*(s|seg|"|min|')?/);
    if (desc && atual) { let v = +desc[1]; if (/min|'/.test(desc[2] || '') || v <= 5) v *= 60; atual.descanso = Math.max(atual.descanso, Math.min(300, v)); }
    const ehCab = /^(treino|ficha|rotina|dia|divis[aã]o)\s*[a-z0-9]{0,3}\b/i.test(l) && !reSeries.test(l) && l.length < 60
      || /^[A-E]\s*[-–:)]\s*\D{3,}$/.test(l) && l.length < 50
      || DIAS_RE.some(([d]) => low.startsWith(d)) && !reSeries.test(l) && l.length < 60 && !/\S\s{3,}\S/.test(bruta);
    if (!ehCab && DIAS_RE.some(([d]) => low.startsWith(d)) && /\S\s{3,}\S/.test(bruta)) continue;   // linha da tabela de divisão semanal   // linha da tabela de divisão semanal
    if (ehCab) { const dias = DIAS_RE.filter(([d]) => low.includes(d)).map(([, i]) => i); novo(l.replace(/[:\-–]\s*$/, '').trim(), [...new Set(dias)]); continue; }
    // linha de tabela: EXERCÍCIO   SÉRIES   REPETIÇÕES   [DESCANSO]   [CARGA]
    const tab = bruta.replace(/^\d{1,2}\s*[.)\-–]\s*/, '').match(/^(.*?[a-zà-ú)\]])\s{2,}(\d{1,2})\s{2,}(\d{1,3}(?:\s*(?:-|–|a|\/)\s*\d{1,3})?)(?:\s{2,}(\d{1,3})\s*(s|seg|segundos|min|')?)?(?:\s{2,}(\d{1,3}(?:[.,]\d+)?)\s*kg)?\s*$/i);
    if (tab && +tab[2] >= 1 && +tab[2] <= 10 && !/^exerc/i.test(tab[1])) {
      if (!atual) novo('Treino importado', []);
      let dsc = tab[4] ? +tab[4] : 0; if (/min|'/.test(tab[5] || '') || (dsc && dsc <= 5)) dsc *= 60;
      const fx = tab[3].replace(/\s+/g, '').replace(/[–\/a]/g, '-');
      atual.ex.push(`${tab[1].replace(/\s+/g, ' ').trim()} ${tab[2]}x${fx}${tab[6] ? ' ' + tab[6] + 'kg' : ''}${dsc ? ' ' + dsc + 's' : ''}`);
      if (dsc) atual.descansos = (atual.descansos || []).concat(dsc);
      continue;
    }
    const tmin = l.match(/^(.{3,50}?)\s*[:\-–]\s*(\d{1,3})\s*(?:min|minutos)\b(.*)$/i) || l.match(/^(.{3,50}?)\s+(\d{1,3})\s*(?:min|minutos)\b(.*)$/i);
    if (tmin && !reSeries.test(l) && /[a-zà-ú]{3,}/i.test(tmin[1]) && !/,/.test(tmin[1]) && !/^(se|reduzir|manter|at[ée]|por|ou|e|evitar|fazer|n[ãa]o)\b/i.test(tmin[1])) { if (!atual) novo('Treino importado', []);
      atual.ex.push(`${tmin[1].replace(/[•·:]+\s*$/, '').trim()} ${tmin[2]}min`); if (tmin[3] && tmin[3].replace(/[•·\s]/g, '').length > 3) addNota(atual.notas, l); continue; }
    let m = l.match(reSeries) || l.match(reSeries2), series, reps, nome;
    if (m) { series = +m[1]; reps = m[2]; nome = l.replace(m[0], ''); }
    else { const t = l.match(/^(.{3,}?[a-zà-ú)])\s+(\d{1,2})\s+(\d{1,3})(?:\s+(\d{1,3}(?:[.,]\d)?))?(?:\s|$)/i);
      if (t && +t[2] <= 10 && +t[3] <= 60) { series = +t[2]; reps = t[3]; nome = t[1] + (t[4] ? ` ${t[4]}kg` : ''); } }
    if (!series || series > 12) { if (atual && l.length > 3 && /[a-zà-ú]{3,}/i.test(l)) addNota(atual.notas, l0); continue; }
    const kg = l.match(/(\d{1,3}(?:[.,]\d+)?)\s*kg/i);
    nome = nome.replace(/(\d{1,3}(?:[.,]\d+)?)\s*kg/ig, '').replace(/descanso.*$/i, '').replace(/s[ée]ries?|repeti[çc][õo]es|reps?\b/ig, '').replace(/[|·•\-–:;,]+\s*$/,'').replace(/^\s*[|·•\-–:;,]+/,'').replace(/\s{2,}/g, ' ').trim();
    if (!/[a-zà-ú]{3,}/i.test(nome)) continue;
    if (!atual) novo('Treino importado', []);
    const repsTxt = String(reps).replace(/\s+/g, '').replace(/[–\/]/g, '-');
    atual.ex.push(`${nome[0].toUpperCase() + nome.slice(1)} ${series}x${/^\d/.test(repsTxt) ? repsTxt.replace(/a/g, '-') : 12}${kg ? ' ' + kg[1] + 'kg' : ''}`);
  }
  blocos.forEach(b => { if (!b.ex.length && b.dias.length) { const atv = (b.nome.split(/\s[—–-]\s|:\s/)[1] || b.nome).trim(); b.ex.push(`${/aula|treino|calistenia|corrida|caminhada|bike|spinning|strong|funcional|nata/i.test(atv) ? atv : 'Atividade: ' + atv} 60min`); b.notas.unshift('Duração estimada em 60 min; ajuste no app se for diferente.'); } });
  blocos.forEach(b => { if (!b.descanso && b.descansos) { const c = {}; b.descansos.forEach(v => c[v] = (c[v] || 0) + 1); b.descanso = +Object.entries(c).sort((x, y) => y[1] - x[1])[0][0]; } });
  const out = blocos.filter(b => b.ex.length); out.orientacoes = geral.join('\n').trim(); return out;
}
let impBlocos = [];
function sheetImportTreino(){
  openSheet('Importar treino', `<div class="form">
    <p class="small muted" style="margin:0">Envie a ficha do seu treino: <b>PDF</b>, <b>foto</b> da folha, <b>JSON</b> ou um <b>texto</b>. O app separa os treinos (A, B, C… ou dias da semana) e os exercícios com séries, repetições e carga. Você confere antes de salvar.</p>
    <label class="btn pri wide" for="itArq">${ic('plus','s')}Escolher arquivo</label><input type="file" id="itArq" accept=".pdf,.txt,.csv,.json,image/*,application/pdf,text/plain,application/json" hidden>
    <details><summary class="small muted" style="cursor:pointer">Ou colar o texto do treino</summary><textarea class="inp" id="itTxt" rows="6" style="margin-top:8px" placeholder="Treino A - Peito e tríceps&#10;Supino reto 4x10 40kg&#10;Crucifixo 3x12&#10;&#10;Treino B - Costas&#10;Puxada frente 4x12 45kg"></textarea><button type="button" class="btn sec wide" style="margin-top:8px" data-act="itColar">Ler texto</button></details>
    <span class="small muted" id="itStatus"></span>
    <div id="itPrev" style="display:grid;gap:12px"></div>
  </div>`);
  const f = $('#itArq'), st = t => { const e = $('#itStatus'); if (e) e.textContent = t; };
  f.addEventListener('change', async () => { const arq = f.files[0]; if (!arq) return;
    try { const txt = await textoDoArquivo(arq, st); mostrarImport(txt); } catch(e) { st(e.message || 'Não deu para ler o arquivo.'); } f.value = ''; });
}
// JSON: [{nome, dias, descanso, exercicios:[texto | {nome, series, repeticoes|reps, carga|kg}]}] ou {rotinas|treinos: [...]}
function treinoDeJSON(txt){
  let d; try { d = JSON.parse(txt); } catch(e) { return null; }
  let lista = Array.isArray(d) ? d : (d && (d.rotinas || d.treinos || d.fichas || d.divisoes)) || (d && (d.exercicios || d.exercises) ? [d] : null);
  if (!Array.isArray(lista)) return null;
  const diaNum = x => { if (typeof x === 'number') return x % 7; const l = normBusca(x); const f = DIAS_RE.find(([n]) => l.startsWith(normBusca(n).slice(0, 3))); return f ? f[1] : null; };
  return lista.map((r, i) => {
    const exs = (r.exercicios || r.exercises || r.itens || []).map(e => {
      if (typeof e === 'string') return e.trim();
      const nome = String(e.nome || e.exercicio || e.name || '').trim(); if (!nome) return '';
      const dur = parseInt(e.minutos || e.duracao || e.duration || e.min || 0, 10); if (dur && !e.series && !e.sets) return `${nome} ${dur}min`;
      const series = +(e.series || e.sets || 3) || 3, reps = String(e.repeticoes || e.reps || e.repetições || 12).match(/\d+/), kg = parseFloat(String(e.carga || e.kg || e.peso || e.weight || '').replace(',', '.'));
      return `${nome} ${series}x${reps ? reps[0] : 12}${kg ? ' ' + kg + 'kg' : ''}`;
    }).filter(Boolean);
    const desc = parseInt(r.descanso || r.rest || r.descanso_segundos || 0, 10) || 0;
    return {notas: [r.observacoes || r.notas || r.obs || r.notes || ''].flat().filter(Boolean), nome: String(r.nome || r.name || r.treino || 'Treino ' + 'ABCDEFG'[i]).slice(0, 60), dias: [...new Set((Array.isArray(r.dias) ? r.dias : r.dias ? [r.dias] : []).map(diaNum).filter(x => x != null))], ex: exs, descanso: desc};
  }).filter(b => b.ex.length);
}
const comOrient = (lista, d) => { if (lista) lista.orientacoes = String((d && (d.orientacoes || d.observacoes || d.diretrizes)) || '').trim(); return lista; };
function mostrarImport(txt){
  let dj = null; try { dj = JSON.parse(txt); } catch(e) {}
  impBlocos = comOrient(treinoDeJSON(txt), dj) || interpretarTreino(txt);
  const st = $('#itStatus'), box = $('#itPrev'); if (!box) return;
  if (!impBlocos.length) { st.textContent = 'Não encontrei exercícios com séries e repetições (ex.: "Supino 4x10"). Cole o texto e ajuste o formato, ou monte a rotina à mão.'; box.innerHTML = ''; if (!$('#itTxt').value) $('#itTxt').value = String(txt).slice(0, 4000); $('#sheetBody details').open = true; return; }
  st.textContent = `Encontrei ${impBlocos.length} ${impBlocos.length === 1 ? 'treino' : 'treinos'} com ${impBlocos.reduce((a, b) => a + b.ex.length, 0)} exercícios. Confira e ajuste:`;
  box.innerHTML = impBlocos.map((b, i) => `<div class="card it-bloco" style="box-shadow:none;display:grid;gap:10px">
      <div class="switch"><input class="inp" id="itN${i}" value="${esc(b.nome)}" aria-label="Nome da rotina"><button type="button" class="sw on" id="itOn${i}" data-act="sw" role="switch" aria-checked="true" aria-label="Importar esta rotina"></button></div>
      <div class="toggles" id="itD${i}">${[1,2,3,4,5,6,0].map(d => `<button type="button" class="${b.dias.includes(d) ? 'on' : ''}" data-act="tgl" data-v="${d}" aria-label="${DOW[d]}">${DOW1[d]}</button>`).join('')}</div>
      <textarea class="inp" id="itE${i}" rows="${Math.min(12, b.ex.length + 1)}">${esc(b.ex.join('\n'))}</textarea>
      <textarea class="inp small" id="itO${i}" rows="${b.notas && b.notas.length ? Math.min(5, b.notas.length + 1) : 2}" placeholder="Orientações deste treino (opcional)">${esc((b.notas || []).join('\n'))}</textarea>
      <label class="small muted">Descanso <select class="inp" id="itR${i}" style="height:36px;display:inline-block;width:auto;margin-left:6px">${[30,45,60,75,90,120,150,180].map(v => opt(String(v), v < 60 ? v + ' s' : (v / 60 | 0) + (v % 60 ? ':' + pad(v % 60) : '') + ' min', String(b.descanso && [30,45,60,75,90,120,150,180].includes(b.descanso) ? b.descanso : 60))).join('')}</select></label>
    </div>`).join('') + (impBlocos.orientacoes ? `<div class="field"><label for="itG">Orientações gerais do plano</label><textarea class="inp" id="itG" rows="8">${esc(impBlocos.orientacoes)}</textarea></div>` : '') + `<button type="button" class="btn pri wide" data-act="itSalvar">Criar rotinas</button>`;
  if (!RM.matches) box.animate([{opacity:0, transform:'translateY(8px)'}, {opacity:1, transform:'none'}], {duration: 360});
}

/* ================= animação ================= */
const mem = new Map();
function tween(el, prop, a, b){ el.style.transition = 'none'; el.style[prop] = a; el.getBoundingClientRect(); el.style.transition = ''; el.style[prop] = b; }
function countUp(el, a, b, dec, f){
  const t0 = performance.now(), D = 900;
  const step = t => { const k = Math.min(1, (t - t0) / D), e = 1 - Math.pow(1 - k, 3); el.textContent = f ? f(a + (b - a) * e) : fmt(a + (b - a) * e, dec); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
function animate(root){
  const still = RM.matches;
  root.querySelectorAll('[data-count]').forEach(el => {
    const k = 'c' + el.dataset.k, v = +el.dataset.count, dec = +(el.dataset.dec || 0);
    const from = mem.has(k) ? mem.get(k) : 0; mem.set(k, v);
    if (el.dataset.brl) { if (still || from === v) el.textContent = brlCurto(v); else countUp(el, from, v, dec, brlCurto); return; }
    if (still || from === v) el.textContent = fmt(v, dec); else countUp(el, from, v, dec);
  });
  root.querySelectorAll('[data-ring]').forEach(el => {
    const k = 'r' + el.dataset.k, v = clamp(+el.dataset.ring), C = +el.dataset.c;
    const from = mem.has(k) ? mem.get(k) : 0; mem.set(k, v);
    if (still || from === v) el.style.strokeDashoffset = C * (1 - v); else tween(el, 'strokeDashoffset', C * (1 - from), C * (1 - v));
  });
  root.querySelectorAll('[data-bar],[data-vbar]').forEach(el => {
    const vert = el.hasAttribute('data-vbar'), v = clamp(+(vert ? el.dataset.vbar : el.dataset.bar));
    const k = 'b' + el.dataset.k, from = mem.has(k) ? mem.get(k) : 0; mem.set(k, v);
    const f = x => vert ? `scaleY(${Math.max(x, .001)})` : `scaleX(${Math.max(x, .001)})`;
    if (still || from === v) el.style.transform = f(v); else tween(el, 'transform', f(from), f(v));
  });
  root.querySelectorAll('[data-draw]').forEach(el => {
    const k = 'd' + el.dataset.k, sig = el.dataset.draw, svg = el.closest('svg');
    if (mem.get(k) === sig || still) { mem.set(k, sig); return; }
    mem.set(k, sig);
    const L = el.getTotalLength();
    el.style.strokeDasharray = L; tween(el, 'strokeDashoffset', L, 0);
    el.style.transition = 'stroke-dashoffset 1.1s var(--ease)';
    svg.querySelectorAll('.ar,.pt,.tag').forEach(x => tween(x, 'opacity', 0, ''));
  });
}

/* ================= render ================= */
let lastTabIdx = 0;
function render(entering, dir){
  const v = $('#view');
  const flips = {};
  if (!entering) v.querySelectorAll('[data-flip]').forEach(el => flips[el.dataset.flip] = el.getBoundingClientRect());
  const fn = VIEWS[ui.tab]; v.innerHTML = fn();
  v.querySelectorAll('.rv').forEach((el, i) => el.style.setProperty('--i', Math.min(i, 10)));
  v.querySelectorAll('.seg').forEach(placeThumb);
  if (entering) {
    v.classList.remove('enter','from-r','from-l'); void v.offsetWidth;
    v.classList.add('enter'); if (dir) v.classList.add(dir);
  } else if (!RM.matches) {
    v.querySelectorAll('[data-flip]').forEach(el => {
      const a = flips[el.dataset.flip]; if (!a) return; const b = el.getBoundingClientRect();
      const dy = a.top - b.top; if (Math.abs(dy) < 1) return;
      el.animate([{transform:`translateY(${dy}px)`}, {transform:'none'}], {duration: 420, easing: 'cubic-bezier(.22,.8,.24,1)'});
    });
  }
  animate(v);
  bindCharts(v);
  if (ui.tab === 'agenda') { ensureGoogle(ui.agendaDia); }
  if (ui.tab === 'hoje') { ensureGoogle(today()); }
}
function ensureGoogle(day){ if (hasTok() && gcache[day] === undefined) loadGoogleDay(day); }
function placeThumb(seg){
  const bs = [...seg.querySelectorAll('button')], i = Math.max(0, bs.findIndex(b => b.classList.contains('on')));
  let th = seg.querySelector('.thumb'); if (!th) { th = document.createElement('span'); th.className = 'thumb'; seg.prepend(th); }
  th.style.width = `calc((100% - 6px) / ${bs.length})`; th.style.transform = `translateX(${i * 100}%)`;
}
function renderTabs(){
  const t = $('#tabs');
  t.querySelectorAll('.tab').forEach(x => x.remove());
  TABS.forEach(([k, l]) => t.insertAdjacentHTML('beforeend', `<button class="tab${ui.tab === k ? ' on' : ''}" data-act="tab" data-v="${k}" aria-current="${ui.tab === k ? 'page' : 'false'}">${ic(k)}<span>${l}</span></button>`));
  placePill();
}
function placePill(){
  const i = TABS.findIndex(x => x[0] === ui.tab), pill = $('#tabPill'), w = ($('#tabs').clientWidth - 12) / TABS.length;
  pill.style.width = w + 'px'; pill.style.transform = `translateX(${i * w}px)`;
}
addEventListener('resize', () => { if (me) placePill(); });

function head(eyebrow, title, actions=''){
  const ava = me && me.photoURL ? `<img src="${esc(me.photoURL)}" alt="" referrerpolicy="no-referrer">` : initials(me && me.displayName);
  const tm = temaAtual(), tIc = tm === 'dark' ? 'moon' : tm === 'light' ? 'sun' : 'auto';
  return `<header class="head rv"><div><p class="eyebrow">${eyebrow}</p><h1>${title}</h1></div><div class="head-actions">${actions}<button class="round ghost tema-btn" data-act="temaRapido" aria-label="Tema: ${({auto:'automático', light:'claro', dark:'escuro'})[tm]}. Tocar para trocar">${ic(tIc)}</button><button class="avatar" data-act="ajustes" aria-label="Ajustes e conta">${ava}</button></div></header>`;
}
const addBtn = (act, label) => `<button class="round" data-act="${act}" aria-label="${label}">${ic('plus')}</button>`;
const empty = (icon, t, p, btn='') => `<div class="empty">${ic(icon)}<b>${t}</b><p>${p}</p>${btn}</div>`;
const seg = (act, opts, cur) => `<div class="seg" role="tablist">${opts.map(([k,l]) => `<button class="${k===cur?'on':''}" data-act="${act}" data-v="${k}" role="tab" aria-selected="${k===cur}">${l}</button>`).join('')}</div>`;
function ring(v, size, stroke, key, color='var(--accent)', inner=''){
  const r = (size - stroke) / 2, C = 2 * Math.PI * r;
  return `<div class="ring" style="width:${size}px;height:${size}px"><svg width="${size}" height="${size}"><circle class="trk" cx="${size/2}" cy="${size/2}" r="${r}" stroke-width="${stroke}" fill="none"/><circle class="bar" cx="${size/2}" cy="${size/2}" r="${r}" stroke="${color}" stroke-width="${stroke}" fill="none" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C}" data-ring="${clamp(v)}" data-c="${C}" data-k="${key}"/></svg><div class="ctr">${inner}</div></div>`;
}
const hbar = (v, key, color) => `<div class="hbar"><i style="${color?`background:${color};`:''}transform:scaleX(0)" data-bar="${clamp(v)}" data-k="${key}"></i></div>`;

/* ---------- regras derivadas ---------- */
const ativos = () => CLI().filter(c => ATIVAS.includes(c.etapa));
const dueClientes = () => { const t = today(); return ativos().filter(c => c.lembrete && c.lembrete.slice(0,10) <= t).sort(byKey('lembrete')); };
function whenLabel(lem){
  if (!lem) return {txt:'Sem lembrete', cls:'flat'};
  const d = lem.slice(0,10), t = today(), hr = lem.slice(11,16);
  if (d < t) return {txt:`Atrasado · ${ddmm(d)}`, cls:'down'};
  if (d === t) return {txt:`Hoje ${hr}`, cls:'up'};
  if (d === addDays(t,1)) return {txt:`Amanhã ${hr}`, cls:'flat'};
  return {txt:`${ddmm(d)} ${hr}`, cls:'flat'};
}
const pesoSorted = () => [...S.peso.items].sort(byKey('data'));
function pesoDelta(days){
  const s = pesoSorted(); if (s.length < 2) return null;
  const last = s[s.length-1], ref = [...s].reverse().find(x => x.data <= addDays(last.data, -days)) || s[0];
  return ref === last ? null : +(last.kg - ref.kg).toFixed(1);
}
const ajusteDia = dia => ((S.treinos.ajustes || {})[dia]) || null;
const rotinasDe = dia => { const a = ajusteDia(dia); if (a && Array.isArray(a.rotinas)) return a.rotinas.map(id => find(S.treinos.rotinas, id)).filter(Boolean);
  return S.treinos.rotinas.filter(r => (r.dias||[]).includes(parseD(dia).getDay())); };
const exerciciosDoDia = (r, dia) => { const a = ajusteDia(dia); return a && a.ex && Array.isArray(a.ex[r.id]) ? a.ex[r.id] : (r.exercicios || []); };
function setAjuste(dia, fn){ S.treinos.ajustes = S.treinos.ajustes || {}; const a = S.treinos.ajustes[dia] || {}; fn(a);
  if ((!a.ex || !Object.keys(a.ex).length) && !Array.isArray(a.rotinas)) delete S.treinos.ajustes[dia]; else S.treinos.ajustes[dia] = a;
  const lim = addDays(today(), -60); Object.keys(S.treinos.ajustes).forEach(d => { if (d < lim) delete S.treinos.ajustes[d]; }); }
function sheetDiaTreino(dia){
  const rot = rotinasDe(dia), a = ajusteDia(dia), dd = parseD(dia), feito = treinoFeito(dia), t = today();
  const titulo = (dia === t ? 'Hoje' : DOW[dd.getDay()]) + ', ' + ddmm(dia);
  openSheet('Treino · ' + titulo, `<div class="form">
    <div class="field"><label for="dRot">Rotina deste dia</label><select class="inp" id="dRot"><option value="">Descanso (sem treino)</option>${S.treinos.rotinas.map(r => opt(r.id, r.nome, rot[0] ? rot[0].id : '')).join('')}</select>
      <span class="small muted">${a && Array.isArray(a.rotinas) ? 'Alterado só neste dia.' : 'Conforme a programação da semana.'}</span></div>
    ${rot.map(r => { const exs = exerciciosDoDia(r, dia), mud = a && a.ex && a.ex[r.id];
      return `<div class="field"><label for="dEx_${r.id}">Exercícios de ${esc(r.nome)} neste dia${mud ? ' <span class="pill warn">alterado</span>' : ''}</label>
        <textarea class="inp" id="dEx_${r.id}" data-rot="${r.id}" rows="${Math.min(12, exs.length + 1)}">${esc(exs.join('\n'))}</textarea>
        <span class="small muted">Troque, inclua ou tire exercícios. Vale só para ${dia === t ? 'hoje' : 'este dia'}; a rotina continua igual.</span></div>`; }).join('')}
    ${r0Notas(rot)}
    <div class="switch"><div><b>Também mudar a rotina</b><div class="small muted">Aplica as mudanças de exercícios em todas as semanas</div></div><button type="button" class="sw" id="dSempre" data-act="sw" role="switch" aria-checked="false"></button></div>
    <button type="button" class="btn pri wide" data-act="diaSalvar" data-v="${dia}">Salvar este dia</button>
    ${a ? `<button type="button" class="btn sec wide" data-act="diaRestaurar" data-v="${dia}">Voltar ao treino programado</button>` : ''}
    ${dia <= t ? `<button type="button" class="btn sec wide" data-act="diaTreino" data-v="${dia}">${feito ? 'Desmarcar treino feito' : 'Marcar treino como feito'}</button>` : ''}
  </div>`);
  const sel = $('#dRot'); sel.addEventListener('change', () => { setAjuste(dia, x => { x.rotinas = sel.value ? [sel.value] : []; if (x.ex) Object.keys(x.ex).forEach(k => { if (k !== sel.value) delete x.ex[k]; }); }); save('treinos'); sheetDiaTreino(dia); render(false); });
}
const r0Notas = rot => rot.filter(r => r.notas).map(r => `<details class="ts-notas"><summary>Orientações de ${esc(r.nome)}</summary><p>${esc(r.notas).replace(/\n/g, '<br>')}</p></details>`).join('');
const treinoFeito = dia => S.treinos.feitos.some(f => f.data === dia);
const refeicoesDe = dia => S.alimentacao.refeicoes.filter(r => r.data === dia);
const somaDia = dia => refeicoesDe(dia).reduce((a, r) => ({p:a.p+(+r.p||0), c:a.c+(+r.c||0), g:a.g+(+r.g||0), k:a.k+mealKcal(r)}), {p:0,c:0,g:0,k:0});
const metaKcal = () => S.alimentacao.metas ? (S.alimentacao.metas.kcal || kcalOf(S.alimentacao.metas)) : 0;
const livrosAtivos = () => S.livros.items.filter(l => !l.concluidoEm);
const lidosAno = () => S.livros.items.filter(l => l.concluidoEm && l.concluidoEm.slice(0,4) === today().slice(0,4)).length;
const cursoProx = c => (c.etapas||[]).find(e => !e.feitaEm);
const cursosAtivos = () => S.cursos.items.filter(c => cursoProx(c));
const atendDia = dia => atend.filter(a => a.inicio && a.inicio.slice(0,10) === dia && a.status !== 'cancelado').sort(byKey('inicio'));


/* ---------- frases (estoicas traduzidas livremente; motivacionais próprias) ----------
   {masculino|feminino} adapta ao tratamento escolhido pela conta */
const FRASES = [["e", "Pare de discutir como deve ser {um homem bom. Seja um|uma mulher boa. Seja uma}.", "Marco Aurélio"], ["m", "Comece de onde está, com o que tem."], ["e", "Quem está em todo lugar não está em lugar nenhum.", "Sêneca"], ["m", "Organize o dia antes que o dia organize você."], ["e", "Nada grande nasce de repente, nem mesmo um cacho de uvas ou um figo.", "Epicteto"], ["m", "Escute o cliente até o fim. A objeção dele é o mapa da venda."], ["e", "Não são as coisas que nos perturbam, mas a opinião que temos sobre elas.", "Epicteto"], ["m", "Treino feito é promessa cumprida com você {mesmo|mesma}."], ["e", "Enquanto adiamos, a vida passa.", "Sêneca"], ["m", "Fale menos de metro quadrado e mais do sonho do cliente."], ["e", "Se não é certo, não faça. Se não é verdade, não diga.", "Marco Aurélio"], ["m", "Seu único concorrente é quem você foi ontem."], ["e", "Se algo externo te perturba, a dor não vem da coisa, mas da sua avaliação dela. E isso você pode mudar agora.", "Marco Aurélio"], ["m", "Seu funil de hoje é o seu salário de daqui a três meses."], ["e", "A riqueza serve ao sábio e manda no tolo.", "Sêneca"], ["m", "Seja {lembrado|lembrada} pelo atendimento, não pelo preço."], ["e", "Enquanto ensinamos, aprendemos.", "Sêneca"], ["m", "Quem desiste no quinto contato nunca vê o sexto virar venda."], ["e", "Livre-se da opinião e você estará {salvo|salva}.", "Marco Aurélio"], ["m", "Quem conhece o produto de cor transmite segurança sem esforço."], ["e", "Não importa o que acontece com você, mas como você reage ao que acontece.", "Epicteto"], ["m", "O corpo que você quer está do outro lado do treino de hoje."], ["e", "O que você quer fazer bem, transforme em hábito.", "Epicteto"], ["m", "Você não precisa estar {motivado|motivada}. Precisa estar {comprometido|comprometida}."], ["e", "Quem sofre antes do necessário sofre mais do que o necessário.", "Sêneca"], ["m", "Prospectar é plantar. Não espere colher o que não plantou."], ["e", "Reivindique-se para si mesmo e guarde o tempo que até agora lhe era tirado.", "Sêneca"], ["m", "Cuidar da saúde também é cuidar da carreira."], ["e", "Faça poucas coisas, se quiser ter tranquilidade.", "Marco Aurélio"], ["m", "O que você faz todo dia importa mais do que o que faz de vez em quando."], ["e", "Querer ser curado já é parte da cura.", "Sêneca"], ["m", "Seu time copia o que você faz, não o que você fala."], ["e", "Quando a preguiça bater de manhã, pense: levanto para fazer o trabalho de um ser humano.", "Marco Aurélio"], ["m", "Grandes metas, passos pequenos, todos os dias."], ["e", "O treino do corpo e o treino da alma andam juntos.", "Musônio Rufo"], ["m", "Foque no que você controla: esforço, atitude e constância."], ["e", "Temos dois ouvidos e uma boca para ouvir o dobro do que falamos.", "Zenão de Cítio"], ["m", "Gente determinada não espera o cenário ideal."], ["e", "Recolha-se em si mesmo. Em lugar nenhum se encontra mais paz do que na própria mente.", "Marco Aurélio"], ["m", "Resultado é rotina repetida."], ["e", "Nenhum vento é favorável para quem não sabe a que porto se dirige.", "Sêneca"], ["m", "A vontade passa. A disciplina fica."], ["e", "Aceite as circunstâncias que a vida te deu e ame as pessoas que ela colocou ao seu lado.", "Marco Aurélio"], ["m", "Celebre as vendas da equipe como se fossem suas."], ["e", "Você precisa mudar de alma, não de lugar.", "Sêneca"], ["m", "A visita de hoje pode ser a chave que alguém recebe amanhã."], ["e", "Não temos pouco tempo. Desperdiçamos muito.", "Sêneca"], ["m", "Faça a ligação que você está adiando."], ["e", "Tudo o mais é dos outros. Só o tempo é nosso.", "Sêneca"], ["m", "Uma equipe forte se constrói com clareza e exemplo."], ["e", "A alma se tinge da cor dos seus pensamentos.", "Marco Aurélio"], ["m", "Elogie em público, corrija em particular."], ["e", "Tire o julgamento e desaparece o “fui prejudicado”. Tire o “fui prejudicado” e desaparece o dano.", "Marco Aurélio"], ["m", "Sua equipe vai até onde você mostra que dá para ir."], ["e", "O bem-estar se alcança aos poucos, e isso não é pouca coisa.", "Zenão de Cítio"], ["m", "Clientes esquecem o que você disse, mas lembram como se sentiram."], ["e", "Seja como o rochedo contra o qual as ondas quebram: ele permanece firme.", "Marco Aurélio"], ["m", "Seu corpo é o lugar onde você mora. Cuide bem dele."], ["e", "As consequências da raiva costumam ser muito piores do que as suas causas.", "Marco Aurélio"], ["m", "O \"não\" de hoje é aprendizado para o \"sim\" de amanhã."], ["e", "Concentre-se no que está à sua frente e faça com seriedade, justiça e cuidado.", "Marco Aurélio"], ["m", "Ninguém compra de quem some."], ["e", "São as dificuldades que mostram quem as pessoas são.", "Epicteto"], ["m", "Quem sonha com a casa própria precisa de alguém {seguro|segura} ao lado."], ["e", "É impossível aprender aquilo que se acha que já sabe.", "Epicteto"], ["m", "Retorno marcado é retorno cumprido."], ["e", "Viver é lutar.", "Sêneca"], ["m", "{Cansado|Cansada}? Descanse. Não desista."], ["e", "Não há nada que a disciplina e o esforço não alcancem.", "Sêneca"], ["m", "O curso de hoje é a promoção de amanhã."], ["e", "O destino conduz quem aceita e arrasta quem resiste.", "Cleantes"], ["m", "O follow-up é onde a maioria desiste e onde você vence."], ["e", "Toda crueldade nasce da fraqueza.", "Sêneca"], ["m", "O sim de amanhã depende da visita de hoje."], ["e", "Uma pessoa sábia não lamenta o que não tem; alegra-se com o que tem.", "Epicteto"], ["m", "Você já passou por dias piores. Este também passa."], ["e", "Olhe para dentro. Dentro está a fonte do bem, e ela não seca se você continuar cavando.", "Marco Aurélio"], ["m", "Suor de hoje, orgulho de amanhã."], ["e", "Às vezes, até viver é um ato de coragem.", "Sêneca"], ["m", "Seja a pessoa que o cliente indica para a família."], ["e", "Ocupe-se do presente. Quem depende do amanhã perde o hoje.", "Sêneca"], ["m", "{Focado|Focada} no processo, o resultado vem."], ["e", "Algumas coisas dependem de nós; outras, não.", "Epicteto"], ["m", "Faça hoje o que o seu eu do futuro vai agradecer."], ["e", "O que impede a ação faz a ação avançar. O que está no caminho se torna o caminho.", "Marco Aurélio"], ["m", "Feito é melhor que perfeito. Agora, melhore."], ["e", "Enquanto estivermos entre as pessoas, cultivemos a humanidade.", "Sêneca"], ["m", "Quem ensina o caminho anda mais rápido também."], ["e", "A vida, se bem vivida, é longa o bastante.", "Sêneca"], ["m", "Hoje é dia de ligar para quem esfriou. Um retorno pode virar uma venda."], ["e", "Pergunte a si mesmo todo dia: que defeito eu corrigi hoje?", "Sêneca"], ["m", "Coordenar é servir quem está na linha de frente."], ["e", "Nada acontece a alguém que não esteja em sua natureza suportar.", "Marco Aurélio"], ["m", "Você é {o único responsável|a única responsável} pelo seu ritmo."], ["e", "Onde a vida é possível, também é possível vivê-la bem.", "Marco Aurélio"], ["m", "Quem lidera dá o exemplo primeiro."], ["e", "Cada um é tão infeliz quanto acredita ser.", "Sêneca"], ["m", "Ninguém se lembra das desculpas, só dos resultados."], ["e", "Ninguém pode ter tudo o que quer, mas pode deixar de querer o que não tem.", "Sêneca"], ["m", "Uma boa simulação vale mais que mil promessas."], ["e", "Quem te ofende não é quem te insulta, mas o seu julgamento sobre o insulto.", "Epicteto"], ["m", "Se cansar, aprenda a descansar, não a parar."], ["e", "A vida é como uma peça de teatro: não importa quanto dura, mas quão bem é representada.", "Sêneca"], ["m", "Organização é liberdade."], ["e", "Se falarem mal de você, responda: não conheciam meus outros defeitos, senão diriam mais.", "Epicteto"], ["m", "Ninguém vai fazer por você. E essa é a melhor notícia."], ["e", "A arte de viver se parece mais com a luta do que com a dança.", "Marco Aurélio"], ["m", "Pequeno progresso ainda é progresso."], ["e", "Não se perca imaginando tudo o que pode dar errado. Pergunte: o que há de insuportável nisto agora?", "Marco Aurélio"], ["m", "Você não precisa ver a escada inteira. Só suba o primeiro degrau."], ["e", "Faça cada coisa como se fosse a última da sua vida.", "Marco Aurélio"], ["m", "Pequenas vitórias todo dia constroem grandes resultados."], ["e", "Nunca diga “perdi”. Diga “devolvi”.", "Epicteto"], ["m", "Cada não te deixa um passo mais perto do sim."], ["e", "Pense no que você tem, não no que falta.", "Marco Aurélio"], ["m", "Todo cliente que disse \"agora não\" pode dizer \"agora sim\"."], ["e", "Se quer ser amado, ame.", "Sêneca"], ["m", "Uma página por dia ainda é um livro por mês."], ["e", "Viva cada dia como se fosse o último: sem agitação, sem apatia, sem fingimento.", "Marco Aurélio"], ["m", "Quem pergunta mais vende melhor."], ["e", "Sem um adversário, a virtude enfraquece.", "Sêneca"], ["m", "Não conte os dias. Faça os dias contarem."], ["e", "Ninguém é mais infeliz do que quem nunca enfrentou a adversidade: nunca pôde se pôr à prova.", "Sêneca"], ["m", "Investir em conhecimento rende os melhores juros."], ["e", "Escolha um modelo de vida e examine a sua por ele.", "Sêneca"], ["m", "Seja constante, não {intenso|intensa} só por um dia."], ["e", "Agarre cada hora. Dependerá menos do amanhã quem se apossar do hoje.", "Sêneca"], ["m", "O melhor momento para começar foi ontem. O segundo melhor é agora."], ["e", "A melhor vingança é não ser como quem te feriu.", "Marco Aurélio"], ["m", "Meta dividida pela equipe é meta mais leve."], ["e", "Comece a viver agora e conte cada dia como uma vida à parte.", "Sêneca"], ["m", "Mantenha a promessa que você fez a si {mesmo|mesma}."], ["e", "Melhor tropeçar com os pés do que com a língua.", "Zenão de Cítio"], ["m", "Atenção aos detalhes transforma visita em contrato."], ["e", "O universo é mudança; a vida é opinião.", "Marco Aurélio"], ["m", "Consistência vence talento quando o talento não é consistente."], ["e", "Não aja como se fosse viver dez mil anos. Enquanto vive, enquanto pode, seja bom.", "Marco Aurélio"], ["m", "Energia para vender também se constrói na academia."], ["e", "Muito pouco é preciso para uma vida feliz. Está tudo dentro de você, no seu modo de pensar.", "Marco Aurélio"], ["m", "Beba água, durma bem, treine. O resto fica mais fácil."], ["e", "Uma grande fortuna é uma grande escravidão.", "Sêneca"], ["m", "Não espere a segunda-feira. Comece agora."], ["e", "Ninguém se cansa de ser ajudado. Não se canse de ajudar.", "Marco Aurélio"], ["m", "A balança mostra um número. O espelho e a disposição mostram o progresso."], ["e", "O que importa não é o que você suporta, mas como suporta.", "Sêneca"], ["m", "Celebre o caminho, não só a chegada."], ["e", "Se fizer algo bom com esforço, o esforço passa e o bem fica. Se fizer algo vergonhoso com prazer, o prazer passa e a vergonha fica.", "Musônio Rufo"], ["m", "Uma indicação vale mais que mil anúncios."], ["e", "Antes de agir, pense no que vem antes e no que vem depois.", "Epicteto"], ["m", "Cada refeição é uma nova chance."], ["e", "Sofremos mais na imaginação do que na realidade.", "Sêneca"], ["m", "O cliente compra confiança antes de comprar o imóvel."], ["e", "Pela manhã, prepare-se: hoje vou encontrar gente difícil. Nenhuma delas pode me tirar do meu caminho.", "Marco Aurélio"], ["m", "Agenda cheia de retornos é agenda cheia de oportunidades."], ["e", "O fogo prova o ouro; a adversidade prova os fortes.", "Sêneca"], ["m", "Fechar uma venda começa no primeiro \"bom dia\"."], ["e", "Você tem poder sobre a sua mente, não sobre os acontecimentos. Perceba isso e encontrará força.", "Marco Aurélio"], ["m", "Seu nome é a sua marca. Cuide dele em cada atendimento."], ["e", "O maior remédio para a raiva é a espera.", "Sêneca"], ["m", "Calma no atendimento, firmeza na negociação."], ["e", "Não é pobre quem tem pouco, mas quem deseja mais.", "Sêneca"], ["m", "Ação cura o medo."], ["e", "Não explique a sua filosofia. Viva-a.", "Epicteto"], ["m", "Não é sobre ser {perfeito|perfeita} na dieta. É sobre voltar ao plano na próxima refeição."], ["e", "Não é porque as coisas são difíceis que não ousamos; é porque não ousamos que elas são difíceis.", "Sêneca"], ["m", "Quem lê mais argumenta melhor."], ["e", "O que a razão não resolveu, muitas vezes o tempo resolve.", "Sêneca"], ["m", "Termine o curso que você começou."], ["e", "O que não é bom para a colmeia não é bom para a abelha.", "Marco Aurélio"], ["m", "Força não vem do que você consegue fazer, vem de superar o que achava que não conseguia."], ["e", "Não queira que as coisas aconteçam como você deseja. Queira que aconteçam como acontecem, e você viverá bem.", "Epicteto"], ["m", "Hoje você planta; o mercado colhe no seu tempo."], ["e", "Não gaste o que resta da vida pensando no que os outros fazem.", "Marco Aurélio"], ["m", "Venda é relacionamento com data marcada."], ["e", "Primeiro diga a si mesmo o que você quer ser. Depois faça o que precisa ser feito.", "Epicteto"], ["m", "Termine o dia sabendo que deu o seu melhor."], ["e", "Riqueza não é ter muitas posses, mas ter poucos desejos.", "Epicteto"], ["m", "Liderar é tirar o melhor de cada corretor, um de cada vez."], ["e", "Se alguém me mostrar que estou errado, mudarei com prazer. Busco a verdade.", "Marco Aurélio"], ["m", "Dez minutos de leitura por dia mudam o seu ano."], ["e", "Ninguém é livre se não é {senhor|senhora} de si.", "Epicteto"], ["m", "Aprender algo novo hoje é vantagem amanhã."], ["e", "As circunstâncias não fazem a pessoa; elas a revelam.", "Epicteto"], ["m", "Você nunca se arrepende de um treino feito."], ["e", "Se quer progredir, aceite parecer tolo aos olhos dos outros.", "Epicteto"], ["m", "Dias ruins não definem o mês. Hábitos sim."], ["e", "A parte da vida que realmente vivemos é pequena.", "Sêneca"], ["m", "Desconforto é o preço do crescimento."], ["e", "Conviva com quem pode te tornar melhor.", "Sêneca"], ["m", "Seja 1% melhor que ontem."], ["e", "Só quem se educa é livre.", "Epicteto"], ["m", "Quem acompanha o cliente de perto fecha antes."], ["e", "O tempo é um rio de acontecimentos, e sua correnteza é forte.", "Marco Aurélio"], ["m", "Disciplina é fazer o que precisa ser feito, mesmo sem vontade."], ["e", "Não tenha vergonha de pedir ajuda. Sua tarefa é cumprir o dever, como um soldado no ataque à muralha.", "Marco Aurélio"], ["m", "Seu próximo cliente pode estar na lista que você não ligou."], ["e", "Ao acordar, pense no privilégio de estar {vivo|viva}: respirar, pensar, desfrutar, amar.", "Marco Aurélio"], ["m", "Trate cada cliente como se fosse o único."], ["e", "Ninguém se torna sábio por acaso.", "Sêneca"], ["m", "{Preparado|Preparada} hoje, {tranquilo|tranquila} amanhã."]];
// Palpite pelo primeiro nome da conta Google; a pessoa pode corrigir em Ajustes
const NOMES_F = new Set('ines lourdes beatris alice beatriz isabel raquel ester rute miriam carmen ingrid iris luz liz thais lais yasmin jasmin evelyn kelly shirley sueli suely marli marlene irene helen ellen karen sharon abigail lilian gislaine viviane rosane rosemary rose ruth nicole michele michelle simone denise juliane cristiane daiane eliane rafaele gabriele jaqueline aline caroline adriane luciane solange vitoria vivian miriã agnes mercedes dolores consuelo'.split(' '));
const NOMES_M = new Set('luca lucca joshua noah elias jonas matias tobias isaias jeremias zacarias andrea nicola josue moises davi levi luan ian ivan juan alan allan ryan bryan kauã kaua ruan iuri yuri wesley sidney stanley rodney'.split(' '));
const MASC_E = /(?:lipe|rique|orge|andre|herme|cente|naldo|ique|aque|ilhe)$/;
function generoPorNome(nome){
  const n = String(nome || '').trim().split(/\s+/)[0].normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  if (!n) return null;
  if (NOMES_F.has(n)) return 'f';
  if (NOMES_M.has(n)) return 'm';
  if (/a$/.test(n)) return 'f';
  if (/(?:ane|ene|ine|ise|ice|ele|elle|ete|ette|ly|lly|ie)$/.test(n)) return 'f';
  if (/[oiu]$|[lrsnzmx]$|(?:son|ton)$/.test(n) || MASC_E.test(n)) return 'm';
  return null;
}
const generoAtual = () => (S.prefs && S.prefs.genero) || generoPorNome(me && me.displayName);
const antec = () => { const p = S.prefs || {}, v = +p.antec; return p.antec != null && isFinite(v) && v >= 0 ? v : 15; };
const lembreteAuto = () => !(S.prefs && S.prefs.lembreteAuto === false);
const generoTxt = (t, g) => t.replace(/\{([^|}]*)\|([^}]*)\}/g, (_, m, f) => g === 'f' ? f : m);
function fraseDoMomento(){
  const g = generoAtual();
  const pool = FRASES.filter(f => g || !/\{/.test(f[1]));
  const d = parseD(today()), dia = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 864e5);
  return pool[(dia * 3 + (ui.fraseOff || 0)) % pool.length];
}
function cardFrase(){
  const g = generoAtual(), f = fraseDoMomento();
  const est = f[0] === 'e';
  return `<section class="card frase rv" id="fraseCard"><div class="sec-row"><span class="frase-tag ${est ? 'est' : 'mot'}">${est ? 'Estoicismo' : 'Motivação'}</span>
      <button class="mini" data-act="outraFrase" aria-label="Mostrar outra frase">Outra frase</button></div>
    <blockquote class="frase-txt" id="fraseTxt"><p>${esc(generoTxt(f[1], g))}</p>${f[2] ? `<cite>${esc(f[2])}</cite>` : ''}</blockquote>
    ${g ? '' : `<div class="frase-gen"><span class="small muted">Como as frases devem falar com você?</span><div class="btnrow"><button class="mini" data-act="genero" data-v="m">No masculino</button><button class="mini" data-act="genero" data-v="f">No feminino</button></div></div>`}
  </section>`;
}


/* ---------- tabela de alimentos: valores aproximados por 100 g (ou 100 ml), base TACO e rótulos comuns ----------
   [nome, kcal, proteína, carbo, gordura, porção, gramas da porção] */
const ALIMENTOS = [
  ['Arroz branco cozido',128,2.5,28.1,0.2,'escumadeira',90],['Arroz integral cozido',124,2.6,25.8,1.0,'escumadeira',90],
  ['Feijão carioca cozido',76,4.8,13.6,0.5,'concha',100],['Feijão preto cozido',77,4.5,14.0,0.5,'concha',100],
  ['Feijoada',117,8.7,11.6,6.5,'concha',150],['Macarrão cozido',158,5.8,30.9,0.9,'pegador',110],
  ['Batata inglesa cozida',52,1.2,11.9,0.1,'unidade média',140],['Batata doce cozida',77,0.6,18.4,0.1,'unidade média',150],
  ['Batata frita',267,5.0,35.6,13.1,'porção pequena',100],['Mandioca cozida',125,0.6,30.1,0.3,'pedaço',100],
  ['Cuscuz de milho cozido',113,2.2,25.3,0.7,'fatia',150],['Milho verde',98,3.2,17.1,2.4,'colher de sopa',25],
  ['Farofa / farinha de mandioca',365,1.2,89.2,0.3,'colher de sopa',15],['Pão francês',300,8.0,58.6,3.1,'unidade',50],
  ['Pão de forma tradicional',268,8.0,50.0,3.5,'fatia',25],['Pão de forma integral',253,9.4,49.9,3.7,'fatia',25],
  ['Pão de queijo',363,5.1,34.2,24.6,'unidade',25],['Goma de tapioca',240,0.2,59.6,0.1,'tapioca média',60],
  ['Aveia em flocos',394,13.9,66.6,8.5,'colher de sopa',15],['Granola',420,10.0,68.0,12.0,'colher de sopa',15],
  ['Biscoito cream cracker',432,10.1,68.7,14.4,'unidade',6],['Pizza de muçarela',266,11.0,33.0,10.0,'fatia',110],
  ['Peito de frango grelhado',159,32.0,0,2.5,'filé',120],['Coxa de frango assada',215,28.5,0,11.0,'unidade',90],
  ['Patinho grelhado',219,35.9,0,7.3,'bife',100],['Alcatra grelhada',241,31.9,0,11.6,'bife',100],
  ['Contrafilé grelhado',278,32.4,0,15.5,'bife',100],['Picanha grelhada',289,26.4,0,19.6,'fatia',100],
  ['Carne moída refogada',212,26.7,0,10.9,'porção',100],['Lombo de porco assado',210,35.7,0,6.4,'fatia',100],
  ['Linguiça toscana grelhada',296,23.0,0,22.0,'gomo',60],['Tilápia grelhada',128,26.0,0,2.7,'filé',120],
  ['Salmão grelhado',229,26.0,0,14.0,'filé',120],['Atum em lata (água)',116,26.0,0,1.0,'lata drenada',120],
  ['Hambúrguer bovino grelhado',250,20.0,2.0,18.0,'unidade',90],
  ['Ovo cozido',146,13.3,0.6,9.5,'unidade',50],['Ovo frito',240,15.6,1.2,18.6,'unidade',50],['Clara de ovo',52,11.0,0.7,0.2,'unidade',33],
  ['Whey protein (genérico)',380,75.0,8.0,5.0,'scoop',30],
  ["Whey concentrado Growth Whey Protein Concentrado (suplemento)", 400, 80.0, 8.0, 6.0, "scoop", 30],["Whey concentrado Max Titanium 100% Whey (suplemento)", 388, 60.0, 20.0, 7.5, "scoop", 40],["Whey concentrado Integralmédica Nutri Whey Protein (suplemento)", 400, 66.7, 16.7, 6.7, "scoop", 30],["Whey concentrado Probiótica 100% Whey (suplemento)", 393, 66.7, 16.7, 6.7, "scoop", 30],["Whey concentrado Darkness 100% Whey (suplemento)", 400, 70.0, 13.3, 6.7, "scoop", 30],["Whey concentrado Black Skull Whey Protein (suplemento)", 383, 66.7, 13.3, 6.7, "scoop", 30],["Whey concentrado Dux Nutrition Whey Protein Concentrado (suplemento)", 400, 76.7, 10.0, 6.0, "scoop", 30],["Whey concentrado Atlhetica Nutrition Best Whey (suplemento)", 386, 65.7, 14.3, 7.1, "scoop", 35],["Whey concentrado Soldiers Nutrition 100% Whey (suplemento)", 390, 70.0, 13.3, 5.7, "scoop", 30],["Whey concentrado Bodyaction Whey Protein (suplemento)", 383, 66.7, 16.7, 5.0, "scoop", 30],["Whey concentrado New Millen Whey Protein (suplemento)", 393, 66.7, 16.7, 6.7, "scoop", 30],["Whey concentrado Myprotein Impact Whey Protein (suplemento)", 412, 84.0, 4.0, 7.6, "scoop", 25],["Whey concentrado Optimum Nutrition Gold Standard 100% Whey (suplemento)", 400, 80.0, 10.0, 5.0, "scoop", 30],["Whey concentrado Dymatize Elite 100% Whey (suplemento)", 394, 75.8, 9.1, 6.1, "scoop", 33],["Whey concentrado MuscleTech Nitro-Tech Whey Gold (suplemento)", 394, 72.7, 9.1, 6.1, "scoop", 33],["Whey concentrado Universal Ultra Whey Pro (suplemento)", 394, 60.6, 21.2, 7.6, "scoop", 33],["Whey concentrado Rule 1 Whey Blend (suplemento)", 387, 77.4, 9.7, 4.8, "scoop", 31],["Whey concentrado Ghost Whey Protein (suplemento)", 371, 71.4, 11.4, 4.3, "scoop", 35],["Whey isolado Growth Whey Isolado (suplemento)", 373, 90.0, 2.0, 1.0, "scoop", 30],["Whey isolado Max Titanium Top Whey Isolado (suplemento)", 367, 83.3, 5.0, 1.7, "scoop", 30],["Whey isolado Integralmédica Whey 100% Pure Isolado (suplemento)", 373, 83.3, 5.0, 1.7, "scoop", 30],["Whey isolado Dux Nutrition Whey Isolado (suplemento)", 367, 86.7, 2.7, 1.3, "scoop", 30],["Whey isolado Essential Nutrition Whey Isolado (suplemento)", 367, 86.7, 3.3, 0.7, "scoop", 30],["Whey isolado Black Skull Whey Isolado (suplemento)", 367, 83.3, 5.0, 1.3, "scoop", 30],["Whey isolado Myprotein Impact Whey Isolado (suplemento)", 372, 88.0, 2.4, 0.4, "scoop", 25],["Whey isolado Dymatize ISO100 (suplemento)", 367, 83.3, 3.3, 1.7, "scoop", 30],["Whey isolado Optimum Nutrition Gold Standard 100% Isolate (suplemento)", 367, 83.3, 3.3, 1.7, "scoop", 30],["Whey isolado Isopure Zero Carb (suplemento)", 323, 80.6, 0.0, 1.6, "scoop", 31],["Whey isolado MuscleTech Nitro-Tech 100% Whey Isolate (suplemento)", 367, 83.3, 3.3, 1.7, "scoop", 30],["Whey isolado Rule 1 Protein Isolado (suplemento)", 367, 83.3, 3.3, 1.7, "scoop", 30],["Whey hidrolisado Growth Whey Hidrolisado (suplemento)", 380, 83.3, 5.0, 3.0, "scoop", 30],["Whey hidrolisado Integralmédica Whey Hidrolisado (suplemento)", 383, 80.0, 6.7, 3.3, "scoop", 30],["Whey hidrolisado Max Titanium Top Whey 3W Hidrolisado (suplemento)", 383, 80.0, 6.7, 3.3, "scoop", 30],["Whey hidrolisado Darkness Hydro Whey (suplemento)", 380, 80.0, 6.7, 3.3, "scoop", 30],["Whey hidrolisado Dux Nutrition Whey Hidrolisado (suplemento)", 373, 83.3, 3.3, 2.7, "scoop", 30],["Whey hidrolisado Optimum Nutrition Platinum Hydrowhey (suplemento)", 359, 76.9, 5.1, 2.6, "scoop", 39],["Whey hidrolisado Dymatize ISO100 Hydrolyzed (suplemento)", 367, 83.3, 3.3, 1.7, "scoop", 30],["Whey blend 3W Max Titanium Top Whey 3W (suplemento)", 388, 62.5, 17.5, 7.5, "scoop", 40],["Whey blend 3W Integralmédica Whey 3W (suplemento)", 400, 60.0, 22.5, 7.5, "scoop", 40],["Whey blend 3W Probiótica 3W Whey Protein (suplemento)", 388, 60.0, 20.0, 7.5, "scoop", 40],["Whey blend 3W BSN Syntha-6 (suplemento)", 426, 46.8, 31.9, 12.8, "scoop", 47],["Whey blend 3W Universal Ultra Whey Pro 3W (suplemento)", 388, 60.0, 20.0, 7.5, "scoop", 40],["Caseína Optimum Nutrition Gold Standard 100% Casein (suplemento)", 353, 70.6, 8.8, 2.9, "scoop", 34],["Caseína Dymatize Elite Casein (suplemento)", 371, 71.4, 8.6, 2.9, "scoop", 35],["Caseína Max Titanium Caseína (suplemento)", 367, 73.3, 10.0, 3.3, "scoop", 30],["Albumina Naturovos (suplemento)", 370, 80.0, 6.7, 0.0, "colher (30 g)", 30],["Albumina Max Titanium Albumina (suplemento)", 367, 80.0, 6.7, 0.0, "colher (30 g)", 30],["Proteína vegana Essential Nutrition Vegan Protein (suplemento)", 383, 66.7, 10.0, 8.3, "scoop", 30],["Proteína vegana Growth Proteína Vegana Ervilha (suplemento)", 383, 73.3, 6.7, 6.7, "scoop", 30],["Proteína vegana Dux Nutrition Proteína Vegetal (suplemento)", 390, 70.0, 10.0, 6.7, "scoop", 30],["Proteína vegana Myprotein Vegan Blend (suplemento)", 373, 66.7, 10.0, 8.3, "scoop", 30],["Colágeno hidrolisado (média das marcas) (suplemento)", 360, 90.0, 0.0, 0.0, "dose", 10],["Colágeno Essential Nutrition Collagen 2 Body (suplemento)", 367, 83.3, 8.3, 0.0, "dose", 12],["Hipercalórico Max Titanium Mass Titanium 17500 (suplemento)", 375, 25.0, 65.0, 2.5, "dose", 120],["Hipercalórico Integralmédica Massa Pro Mega (suplemento)", 373, 20.0, 68.7, 2.0, "dose", 150],["Hipercalórico Probiótica Mass 4600 (suplemento)", 375, 16.7, 73.3, 1.7, "dose", 120],["Hipercalórico Darkness Mass (suplemento)", 373, 20.0, 66.7, 2.7, "dose", 150],["Hipercalórico Black Skull Mass Muscle Gainer (suplemento)", 373, 20.0, 66.7, 2.7, "dose", 150],["Hipercalórico Growth Hipercalórico (suplemento)", 380, 20.0, 70.0, 2.0, "dose", 100],["Hipercalórico Atlhetica Nutrition Mass Evolution (suplemento)", 375, 18.3, 70.8, 2.1, "dose", 120],["Hipercalórico Optimum Nutrition Serious Mass (suplemento)", 374, 15.0, 75.4, 1.3, "dose", 334],["Hipercalórico Dymatize Super Mass Gainer (suplemento)", 384, 15.6, 73.6, 2.7, "dose", 333],["Hipercalórico MuscleTech Mass-Tech Extreme 2000 (suplemento)", 355, 20.7, 58.6, 3.1, "dose", 290],["Hipercalórico BSN True-Mass (suplemento)", 424, 27.9, 57.6, 9.1, "dose", 165],["Hipercalórico Universal Real Gains (suplemento)", 406, 23.6, 66.0, 5.7, "dose", 106],["Pré-treino Max Titanium Horus (suplemento)", 200, 0.0, 50.0, 0.0, "dose", 10],["Pré-treino Integralmédica Évora PW (Darkness) (suplemento)", 111, 0.0, 27.8, 0.0, "dose", 9],["Pré-treino Black Skull Bone Crusher (suplemento)", 250, 0.0, 60.0, 0.0, "dose", 10],["Pré-treino Probiótica Pre-Workout (suplemento)", 200, 0.0, 50.0, 0.0, "dose", 10],["Pré-treino Dux Nutrition Pré-Treino (suplemento)", 150, 0.0, 35.0, 0.0, "dose", 10],["Pré-treino Soldiers Nutrition Cosmic Pre-Workout (suplemento)", 200, 0.0, 50.0, 0.0, "dose", 10],["Pré-treino Growth Pré-Treino Haze (suplemento)", 200, 0.0, 50.0, 0.0, "dose", 10],["Pré-treino Cellucor C4 Original (suplemento)", 77, 0.0, 15.4, 0.0, "dose", 6.5],["Pré-treino Optimum Nutrition Gold Standard Pre-Workout (suplemento)", 100, 0.0, 30.0, 0.0, "dose", 10],["Pré-treino Ghost Legend (suplemento)", 38, 0.0, 7.7, 0.0, "dose", 13],["Pré-treino Demons Lab Insane Clown (suplemento)", 150, 0.0, 35.0, 0.0, "dose", 10],["Pré-treino MuscleTech Vapor X5 (suplemento)", 125, 0.0, 25.0, 0.0, "dose", 8],["Creatina monohidratada (média das marcas) (suplemento)", 0, 0.0, 0.0, 0.0, "dose", 3],["Creatina Growth Creatina (suplemento)", 0, 0.0, 0.0, 0.0, "dose", 3],["Creatina Max Titanium Creatina (suplemento)", 0, 0.0, 0.0, 0.0, "dose", 3],["Creatina Integralmédica Creatina Hardcore (suplemento)", 0, 0.0, 0.0, 0.0, "dose", 3],["Creatina Dux Nutrition Creatina Creapure (suplemento)", 0, 0.0, 0.0, 0.0, "dose", 3],["Creatina Optimum Nutrition Micronized Creatine (suplemento)", 0, 0.0, 0.0, 0.0, "dose", 5],["BCAA em pó (média das marcas) (suplemento)", 400, 94.0, 0.0, 0.0, "dose", 5],["BCAA Max Titanium BCAA Drink (suplemento)", 400, 90.0, 6.0, 0.0, "dose", 5],["BCAA Scivation Xtend BCAA (suplemento)", 36, 0.0, 7.1, 0.0, "dose", 14],["Glutamina (média das marcas) (suplemento)", 400, 100.0, 0.0, 0.0, "dose", 5],["Beta-alanina (média das marcas) (suplemento)", 0, 0.0, 0.0, 0.0, "dose", 3],["Maltodextrina (média das marcas) (suplemento de carboidrato)", 380, 0.0, 95.0, 0.0, "dose", 50],["Dextrose (média das marcas) (suplemento de carboidrato)", 380, 0.0, 95.0, 0.0, "dose", 30],["Palatinose (suplemento de carboidrato)", 400, 0.0, 100.0, 0.0, "dose", 30],["Waxy maize (suplemento de carboidrato)", 380, 0.0, 95.0, 0.0, "dose", 30],["Gel de carboidrato (sachê) (suplemento de carboidrato)", 267, 0.0, 66.7, 0.0, "sachê", 30],["Barra de proteína Bold Bar (suplemento)", 377, 33.3, 33.3, 13.3, "barra", 60],["Barra de proteína Integralmédica Nutri Whey Bar (suplemento)", 367, 26.7, 33.3, 13.3, "barra", 30],["Barra de proteína Probiótica Protein Crisp Bar (suplemento)", 389, 33.3, 26.7, 17.8, "barra", 45],["Barra de proteína Max Titanium Top Whey Bar (suplemento)", 341, 36.6, 34.1, 9.8, "barra", 41],["Barra de proteína Growth Barra Proteica (suplemento)", 378, 33.3, 31.1, 13.3, "barra", 45],["Barra de proteína Quest Bar (suplemento)", 317, 35.0, 36.7, 13.3, "barra", 60],["Barra de proteína Grenade Carb Killa (suplemento)", 367, 36.7, 30.0, 15.0, "barra", 60],["Bebida proteica YoPRO 25g de proteína (suplemento)", 64, 10.0, 4.4, 1.0, "garrafa (250 ml)", 250],["Bebida proteica YoPRO 15g de proteína (suplemento)", 52, 6.0, 5.2, 1.0, "garrafa (250 ml)", 250],["Bebida proteica Piracanjuba Whey Zero Lactose (suplemento)", 56, 9.2, 3.2, 0.8, "garrafa (250 ml)", 250],["Bebida proteica Nescau Protein (suplemento)", 70, 5.6, 9.3, 1.1, "garrafa (270 ml)", 270],["Bebida proteica Integralmédica Whey Protein Shake pronto (suplemento)", 56, 9.2, 2.8, 0.8, "garrafa (250 ml)", 250],["Ômega 3 (cápsula de 1 g) (suplemento)", 900, 0.0, 0.0, 100.0, "cápsula", 1],["Cafeína em cápsula (suplemento)", 0, 0.0, 0.0, 0.0, "cápsula", 0.5],["Termogênico em cápsula (suplemento)", 0, 0.0, 0.0, 0.0, "cápsula", 1],["Multivitamínico (suplemento)", 0, 0.0, 0.0, 0.0, "cápsula", 1],['Queijo muçarela',330,22.6,3.0,25.2,'fatia',20],
  ['Queijo minas frescal',264,17.4,3.2,20.2,'fatia',30],['Queijo cottage',98,11.0,3.4,4.3,'colher de sopa',30],
  ['Requeijão',257,9.6,2.4,23.4,'colher de sopa',30],['Presunto',94,14.3,2.1,2.7,'fatia',15],['Peito de peru',105,19.0,2.0,2.4,'fatia',15],
  ['Iogurte natural integral',51,4.1,1.9,3.0,'pote',170],['Iogurte grego',125,5.5,13.0,6.0,'pote',100],
  ['Leite integral',61,3.2,4.6,3.3,'copo (200 ml)',200],['Leite desnatado',35,3.4,4.9,0.2,'copo (200 ml)',200],
  ['Azeite de oliva',884,0,0,100,'colher de sopa',13],['Manteiga',726,0.4,0.1,82.4,'colher de chá',5],
  ['Pasta de amendoim',588,25.0,20.0,50.0,'colher de sopa',15],['Amendoim torrado',606,22.5,18.7,54.0,'punhado',30],
  ['Castanha-do-pará',643,14.5,15.1,63.5,'unidade',4],['Castanha de caju',570,18.5,29.1,46.3,'punhado',20],
  ['Abacate',96,1.2,6.0,8.4,'colher de sopa',30],['Chocolate ao leite',540,7.2,59.6,30.3,'barra pequena',25],
  ['Açúcar',387,0,99.5,0,'colher de chá',5],['Mel',309,0,84.0,0,'colher de sopa',20],
  ['Banana prata',98,1.3,26.0,0.1,'unidade',70],['Maçã',56,0.3,15.2,0,'unidade',130],['Mamão papaia',40,0.5,10.4,0.1,'meia unidade',150],
  ['Laranja',37,1.0,8.9,0.1,'unidade',150],['Morango',30,0.9,6.8,0.3,'xícara',140],['Uva',53,0.7,13.6,0.2,'cacho pequeno',100],
  ['Abacaxi',48,0.9,12.3,0.1,'fatia',100],['Manga',64,0.4,16.7,0.3,'unidade',200],['Melancia',33,0.9,8.1,0,'fatia',200],
  ['Açaí (polpa sem açúcar)',58,0.8,6.2,3.9,'pacote',100],
  ['Alface',11,1.3,1.7,0.2,'prato',50],['Tomate',15,1.1,3.1,0.2,'unidade',100],['Brócolis cozido',25,2.1,4.4,0.5,'porção',60],
  ['Cenoura crua',34,1.3,7.7,0.2,'porção',50],['Abobrinha refogada',25,1.1,4.0,0.6,'porção',80],
  ['Café sem açúcar',2,0.2,0.3,0,'xícara',50],['Suco de laranja natural',33,0.7,7.6,0.1,'copo (250 ml)',250],
  ['Bolinho de feijoada, frito',261,9.8,25.4,14.1,'unidade',35],['Bolinho de cupim, frito',269,11.1,21.7,15.4,'unidade',35],
  ['Refrigerante comum',41,0,10.4,0,'lata (350 ml)',350],
  ['Refrigerante Coca-Cola',42,0,10.6,0,'lata (350 ml)',350],['Refrigerante Coca-Cola Sem Açúcar',0,0,0,0,'lata (350 ml)',350],['Refrigerante Guaraná Antarctica',38,0,9.5,0,'lata (350 ml)',350],['Refrigerante Guaraná Antarctica Zero',0,0,0,0,'lata (350 ml)',350],['Refrigerante Guaraná Antarctica Black',42,0,10.5,0,'lata (350 ml)',350],['Refrigerante Pepsi',42,0,10.4,0,'lata (350 ml)',350],['Refrigerante Pepsi Black (zero)',0,0,0,0,'lata (350 ml)',350],['Refrigerante Pepsi Twist',42,0,10.4,0,'lata (350 ml)',350],['Refrigerante Fanta Laranja',44,0,11.0,0,'lata (350 ml)',350],['Refrigerante Fanta Laranja Zero',0,0,0,0,'lata (350 ml)',350],['Refrigerante Fanta Uva',46,0,11.5,0,'lata (350 ml)',350],['Refrigerante Fanta Guaraná',40,0,10.0,0,'lata (350 ml)',350],['Refrigerante Fanta Maracujá',42,0,10.5,0,'lata (350 ml)',350],['Refrigerante Sprite',33,0,8.3,0,'lata (350 ml)',350],['Refrigerante Sprite Zero',0,0,0,0,'lata (350 ml)',350],['Refrigerante Kuat',40,0,10.0,0,'lata (350 ml)',350],['Refrigerante Kuat Zero',0,0,0,0,'lata (350 ml)',350],['Refrigerante Schweppes Citrus',38,0,9.5,0,'lata (350 ml)',350],['Refrigerante Schweppes Citrus Zero',0,0,0,0,'lata (350 ml)',350],['Refrigerante Schweppes Água Tônica',36,0,9.0,0,'lata (350 ml)',350],['Refrigerante Schweppes Ginger Ale',34,0,8.6,0,'lata (350 ml)',350],['Refrigerante Água Tônica Antarctica',36,0,9.0,0,'lata (350 ml)',350],['Refrigerante Água Tônica Antarctica Zero',0,0,0,0,'lata (350 ml)',350],['Refrigerante Soda Limonada Antarctica',40,0,10.0,0,'lata (350 ml)',350],['Refrigerante Soda Limonada Antarctica Zero',0,0,0,0,'lata (350 ml)',350],['Refrigerante Sukita Laranja',44,0,11.0,0,'lata (350 ml)',350],['Refrigerante Sukita Uva',44,0,11.0,0,'lata (350 ml)',350],['Refrigerante H2OH! Limão',7,0,1.7,0,'lata (350 ml)',350],['Refrigerante Mineirinho',38,0,9.5,0,'lata (350 ml)',350],['Refrigerante Guaraná Jesus',42,0,10.5,0,'lata (350 ml)',350],['Refrigerante Guaraná Baré',40,0,10.0,0,'lata (350 ml)',350],['Refrigerante Guaraná Taí',40,0,10.0,0,'lata (350 ml)',350],['Refrigerante Dolly Guaraná',40,0,10.0,0,'lata (350 ml)',350],['Refrigerante Dolly Laranja',40,0,10.0,0,'lata (350 ml)',350],['Refrigerante Dolly Limão',40,0,10.0,0,'lata (350 ml)',350],['Refrigerante Itubaína',42,0,10.4,0,'lata (350 ml)',350],['Refrigerante Convenção Guaraná',40,0,10.0,0,'lata (350 ml)',350],['Refrigerante Pureza Guaraná',40,0,10.0,0,'lata (350 ml)',350],['Refrigerante Cini Framboesa',42,0,10.5,0,'lata (350 ml)',350],['Refrigerante Cini Guaraná',40,0,10.0,0,'lata (350 ml)',350],['Refrigerante Charrua Guaraná',40,0,10.0,0,'lata (350 ml)',350],['Refrigerante Schin Guaraná',40,0,10.0,0,'lata (350 ml)',350],['Refrigerante Schin Guaraná Zero',0,0,0,0,'lata (350 ml)',350],['Refrigerante Schin Cola',40,0,10.0,0,'lata (350 ml)',350],['Refrigerante Schin Laranja',42,0,10.5,0,'lata (350 ml)',350],['Refrigerante Schin Limão',38,0,9.5,0,'lata (350 ml)',350],['Refrigerante Grapette',44,0,11.0,0,'lata (350 ml)',350],['Refrigerante Crush Laranja',44,0,11.0,0,'lata (350 ml)',350],['Refrigerante Guaraná Real',40,0,10.0,0,'lata (350 ml)',350],['Refrigerante Mate Couro',36,0,9.0,0,'lata (350 ml)',350],['Cerveja pilsen',41,0.6,3.3,0,'lata (350 ml)',350],
  ['Cerveja Brahma, 4,8%',41,0.4,3.2,0,'lata (350 ml)',350],['Cerveja Brahma Duplo Malte, 4,7%',41,0.4,3.4,0,'lata (350 ml)',350],['Cerveja Skol, 4,7%',39,0.4,2.9,0,'lata (350 ml)',350],['Cerveja Antarctica Pilsen, 4,7%',41,0.4,3.3,0,'lata (350 ml)',350],['Cerveja Original, 4,9%',43,0.4,3.6,0,'lata (350 ml)',350],['Cerveja Itaipava, 4,5%',38,0.4,3.0,0,'lata (350 ml)',350],['Cerveja Heineken, 5,0%',42,0.5,3.2,0,'lata (350 ml)',350],['Cerveja Amstel, 4,6%',39,0.4,3.1,0,'lata (350 ml)',350],['Cerveja Budweiser, 5,0%',42,0.4,3.3,0,'lata (350 ml)',350],['Cerveja Stella Artois, 5,0%',43,0.4,3.4,0,'lata (350 ml)',350],['Cerveja Corona, 4,5%',42,0.4,4.0,0,'long neck (330 ml)',330],['Cerveja Spaten, 5,2%',45,0.4,3.6,0,'lata (350 ml)',350],['Cerveja Devassa, 4,8%',41,0.4,3.3,0,'lata (350 ml)',350],['Cerveja Eisenbahn Pilsen, 4,8%',42,0.4,3.5,0,'lata (350 ml)',350],['Cerveja Petra, 4,8%',42,0.4,3.4,0,'lata (350 ml)',350],['Cerveja Crystal, 4,5%',38,0.4,3.0,0,'lata (350 ml)',350],['Cerveja Nova Schin, 4,7%',40,0.4,3.0,0,'lata (350 ml)',350],['Cerveja Kaiser, 4,5%',38,0.4,2.8,0,'lata (350 ml)',350],['Cerveja Império, 4,5%',39,0.4,3.2,0,'lata (350 ml)',350],['Cerveja Michelob Ultra, 3,5%',23,0.2,0.7,0,'lata (350 ml)',350]
];
// Base completa (TBCA + TACO), carregada só quando a tela de refeição abre
let BASE = null, baseLoading = null;
const normBusca = t => String(t||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/[^a-z0-9 ]/g,' ').replace(/\s+/g,' ').trim();
function carregarBase(){
  if (BASE || baseLoading) return baseLoading;
  baseLoading = fetch('alimentos.json').then(r => r.json()).then(d => {
    BASE = d.itens.map(([nome, k, p, c, g, ci]) => { const i = nome.indexOf(' (') > 0 ? nome.indexOf(' (') : nome.indexOf(', ('); return {nome, principal: i > 0 ? nome.slice(0, i) : nome, det: i > 0 ? nome.slice(i + 2).replace(/\)$/, '') : '', k, p, c, g, pn: 'porção', pg: 100, grupo: d.classes[ci], q100: true, busca: normBusca(nome), bp: normBusca(i > 0 ? nome.slice(0, i) : nome)}; });
    BASE.fontes = d.fontes; return BASE;
  }).catch(() => { baseLoading = null; return null; });
  return baseLoading;
}
// Receitas proteicas: nome, calorias e porção
const RECEITAS = [["Milkshake de Ovomaltine fit",330,"copo"],["Milkshake de morango com leite em pó",290,"copo"],["Vitamina de banana com aveia e leite em pó",380,"copo"],["Shake mocha de café com cacau",230,"copo"],["Vitamina de mamão com canela",280,"copo"],["Shake de abacate com cacau",340,"copo"],["Vitamina de morango com iogurte",280,"copo"],["Shake de amendoim com banana",420,"copo"],["Vitamina verde de abacaxi com couve",230,"copo"],["Shake de coco com leite em pó",330,"copo"],["Panqueca proteica de banana",390,"porção"],["Crepioca recheada de frango",400,"porção"],["Omelete de forno de legumes",310,"porção (1/4 da receita)"],["Muffin de ovo na forminha",280,"porção"],["Egg wrap de frango desfiado",390,"porção"],["Ovos mexidos cremosos com requeijão",300,"porção"],["Overnight oats de cacau",390,"pote"],["Pão de frigideira proteico",330,"porção"],["Tortilha espanhola fit",340,"porção (1/4 da receita)"],["Iogurte batido estilo grego",270,"pote"],["Brownie proteico de caneca",330,"caneca"],["Brownie de feijão preto e cacau",260,"porção (1/6 da receita)"],["Brigadeiro proteico de leite em pó",280,"porção"],["Mousse de chocolate com iogurte",280,"pote"],["Mousse de maracujá com cottage",250,"pote"],["Barra de proteína caseira de amendoim e aveia",230,"barra"],["Barrinha gelada de cacau e tâmara",220,"barra"],["Bolinho proteico de caneca de cenoura",320,"caneca"],["Cookie proteico de frigideira",370,"cookie"],["Danoninho proteico caseiro",190,"potinho"],["Sorvete de morango proteico",270,"taça"],["Sorvete de banana com cacau (nice cream)",340,"taça"],["Sorvete de amendoim cremoso",450,"taça"],["Picolé proteico de coco",230,"picolé"],["Sorvete de chocolate com leite em pó",330,"taça"],["Picolé de iogurte com frutas vermelhas",210,"picolé"],["Sorvete de café proteico",250,"taça"],["Açaí proteico de tigela",390,"tigela"],["Sorvete de maracujá com cottage",280,"taça"],["Sanduíche de sorvete com cookie proteico",380,"sanduíche"],["Burrito proteico de frango desfiado",480,"burrito"],["Tacos estilo Big Mac",470,"porção"],["Coxinha de frango na airfryer",420,"porção"],["Bolinho de sardinha assado",360,"porção"],["Enroladinho de wrap com atum",390,"porção"],["Pastel de forno proteico de frango",420,"porção"],["Esfiha aberta fit de carne",430,"porção"],["Hambúrguer caseiro de frango com aveia",310,"hambúrguer"],["Grão de bico crocante temperado",250,"porção (1/4 da receita)"],["Patê de frango com iogurte",230,"porção (1/4 da receita)"],["Frango desfiado de pressão",280,"porção (1/4 da receita)"],["Strogonoff fit de frango",340,"porção (1/4 da receita)"],["Escondidinho proteico de carne",420,"porção (1/4 da receita)"],["Almôndegas assadas ao molho",390,"porção (1/4 da receita)"],["Macarrão cremoso com atum",450,"porção (1/4 da receita)"],["Arroz de sardinha de forno",440,"porção (1/4 da receita)"],["Curry de grão de bico com frango",430,"porção (1/4 da receita)"],["Feijão turbinado com PTS",400,"porção (1/4 da receita)"],["Hambúrguer de lentilha",340,"hambúrguer"],["Salada proteica de atum com grão de bico",420,"porção (1/4 da receita)"],["Fígado acebolado macio",310,"porção (1/4 da receita)"],["Moela ao molho na pressão",300,"porção (1/4 da receita)"],["Fígado de frango ao alho e vinho",280,"porção (1/4 da receita)"],["Patê de fígado cremoso",250,"porção (1/4 da receita)"],["Risoto de moela",480,"porção (1/4 da receita)"],["Fritada de fígado com ovos",360,"porção (1/4 da receita)"],["Tropeiro fit com fígado",480,"porção (1/4 da receita)"],["Espetinho de coração na airfryer",280,"porção"],["Moela com batata na pressão",420,"porção (1/4 da receita)"],["Fígado empanado na airfryer",370,"porção (1/4 da receita)"],["Ovo cozido cremoso com molho de iogurte",290,"porção"],["Omelete recheado de frango desfiado",380,"porção (1/4 da receita)"],["Ovos em conserva de pimenta e vinagre",230,"porção"],["Omelete enrolado recheado",280,"porção (1/4 da receita)"],["Shakshuka fit com grão de bico",360,"porção (1/4 da receita)"],["Ovo frito com borda crocante de queijo",310,"porção"],["Bolo salgado de ovo com aveia",350,"porção (1/4 da receita)"],["Farofa proteica de ovo com aveia",340,"porção (1/4 da receita)"],["Cuscuz recheado com ovo",440,"porção (1/4 da receita)"],["Ovo escalfado no feijão",390,"porção (1/4 da receita)"],["Patê de sardinha com feijão branco e ovo",340,"porção (1/4 da receita)"],["Escondidinho de sardinha com PTS e abóbora",400,"porção (1/4 da receita)"],["Sardinha com grão de bico ao alho e óleo",390,"porção (1/4 da receita)"],["Bolinho de sardinha e PTS assado",370,"porção"],["Cuscuz recheado de sardinha",460,"porção (1/4 da receita)"],["Sardinha na frigideira com farofa de PTS",400,"porção (1/4 da receita)"],["Torta de sardinha de frigideira",390,"porção (1/4 da receita)"],["Sopa de lentilha com sardinha",390,"porção (1/4 da receita)"],["Arroz de sardinha de forno",470,"porção (1/4 da receita)"],["Escabeche de sardinha com grão de bico",390,"porção (1/4 da receita)"],["Sobrecoxa assada com alho e limão",390,"porção"],["Coxa de frango crocante na airfryer",370,"porção"],["Frango desfiado da carcaça na pressão",250,"porção (1/4 da receita)"],["Sobrecoxa em cubos ao molho de tomate",380,"porção (1/4 da receita)"],["Coxinha da asa temperada na airfryer",340,"porção (1/4 da receita)"],["Canja proteica de carcaça",380,"porção (1/4 da receita)"],["Galinhada de sobrecoxa e carcaça",520,"porção (1/4 da receita)"],["Sobrecoxa ao curry com leite de coco light",420,"porção (1/4 da receita)"],["Frango xadrez de sobrecoxa",440,"porção (1/4 da receita)"],["Frango desfiado ao barbecue caseiro",280,"porção (1/4 da receita)"],["Hambúrguer de PTS com aveia",340,"hambúrguer"],["Bolonhesa de PTS",280,"porção (1/4 da receita)"],["Quibe assado de PTS",390,"porção (1/4 da receita)"],["Chili de PTS com feijão",390,"porção (1/4 da receita)"],["Dal de lentilha com especiarias",390,"porção (1/4 da receita)"],["Chana masala (grão de bico ao curry)",420,"porção (1/4 da receita)"],["Escondidinho de PTS com purê de abóbora",390,"porção (1/4 da receita)"],["Sopa de lentilha com PTS",380,"porção (1/4 da receita)"],["Farofa proteica de PTS",320,"porção (1/4 da receita)"],["Croquete de grão de bico na airfryer",400,"porção"],["Pudim proteico de leite em pó",280,"porção (1/4 da receita)"],["Gelatina proteica de morango",170,"pote"],["Flan de chocolate proteico de geladeira",240,"pote"],["Mousse de limão com iogurte",250,"pote"],["Pavê proteico de banana",420,"porção (1/4 da receita)"],["Manjar de coco proteico",310,"porção (1/4 da receita)"],["Pudim de chia com cacau",290,"pote"],["Arroz doce proteico gelado",380,"pote"],["Creme gelado de abacate com limão",340,"pote"],["Cheesecake de pote sem forno",380,"pote"],["Pão de queijo proteico de forno",360,"porção"],["Pão de forma proteico de liquidificador",340,"porção"],["Pão sírio proteico de frigideira",330,"porção"],["Bolo de banana com aveia",360,"porção"],["Rosca proteica de leite em pó",350,"porção"],["Bolo de fubá proteico",370,"porção"],["Bolo de cenoura com cobertura de cacau",370,"porção"],["Muffin salgado de queijo e ervas",390,"porção"],["Bolo de maçã com canela",350,"porção"],["Pão de batata-doce proteico",360,"porção"],["Café proteico cremoso quente",230,"caneca"],["Canjica proteica",390,"porção (1/4 da receita)"],["Chocolate quente proteico",250,"caneca"],["Mingau de aveia proteico",420,"tigela"],["Mingau de fubá proteico",370,"tigela"],["Leite dourado de cúrcuma",230,"caneca"],["Chocolate quente branco de coco",300,"caneca"],["Mocha proteico quente",280,"caneca"],["Mingau de tapioca com leite em pó",390,"tigela"],["Chá de especiarias com leite batido",210,"caneca"],["Potinho de iogurte com granola caseira",340,"pote"],["Homus de potinho com palitos de legumes",310,"pote"],["Mix crocante de amendoim e grão de bico",370,"pote"],["Potinho de cottage com frutas e canela",290,"pote"],["Torta de frango de frigideira",380,"porção (1/4 da receita)"],["Bolota proteica cremosa",370,"porção"],["Pote de frango desfiado com batata-doce",420,"pote"],["Chips crocantes de queijo",260,"pote"],["PTS crocante temperada de pote",250,"pote"],["Pipoca proteica temperada",310,"pote"],["Salgado de frango cremoso",290,"unidade"],["Bolota proteica recheada",250,"unidade"],["Brigadeiro chocolatudo proteico",226,"porção (1/2 da receita)"],["Petit gâteau de caneca",210,"porção"],["Kafta de carne moída com batata-doce e tzatziki",394,"porção (1/4 da receita)"],["Moela com feijão na pressão",491,"porção (1/5 da receita)"],["Omelete de forno com legumes",231,"porção (1/3 da receita)"],["Creme de frango",229,"porção (1/6 da receita)"],["Pavê de maracujá",188,"porção"],["Pudim de potinho proteico",219,"porção"],["Bolo de frigideira proteico",463,"porção"],["Pão de frango",144,"porção"]];
function buscarAlimentos(q){
  const qs = normBusca(q); if (qs.length < 2) return [];
  const ws = qs.split(' ');
  const hit = t => ws.every(w => t.includes(w));
  const meus = (S.alimentacao.meus || []).map(m => Object.assign({meu: true, principal: m.nome}, m)).filter(a => hit(normBusca(a.nome)));
  const nomesMeus = new Set(meus.map(m => normBusca(m.nome).replace(/ receita \d+$/, '')));
  const receitas = RECEITAS.filter(r => !nomesMeus.has(normBusca(r[0]))).map(r => ({nome: r[0] + ' (receita)', principal: r[0], k: r[1], p: 0, c: 0, g: 0, pn: r[2], pg: 100, sp: true, receita: true})).filter(a => hit(normBusca(a.nome)));
  const rapidos = ALIMENTOS.map(a => ({nome:a[0], principal:a[0], k:a[1], p:a[2], c:a[3], g:a[4], pn:a[5], pg:a[6], rapido:true})).filter(a => hit(normBusca(a.nome)));
  const base = (BASE || []).filter(a => hit(a.busca)).map(a => ({a, s: (a.bp.startsWith(ws[0]) ? 0 : a.busca.startsWith(ws[0]) ? 300 : 600) + (ws.every(w => a.bp.includes(w)) ? 0 : 200) + a.bp.length + a.busca.length / 20}))
    .sort((x, y) => x.s - y.s).slice(0, 14).map(x => x.a);
  return meus.concat(receitas.slice(0, 12), rapidos.slice(0, 20), base).slice(0, 30);
}
const mealKcal = r => r.kcal != null ? r.kcal : kcalOf(r);

/* ================= HOJE ================= */
function viewHoje(){
  const t = today(), now = new Date();
  const h = now.getHours(), saud = h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
  const nome = (me.displayName || '').split(' ')[0];
  const tasks = [];
  dueClientes().forEach(c => tasks.push({k:'cli', id:c.id, t:`Retornar ${c.nome}`, s:[P(c.produtoId).nome, B(c.corretorId).nome, whenLabel(c.lembrete)], done:false, late:c.lembrete.slice(0,10) < t, cor:P(c.produtoId).cor}));
  CLI().filter(c => (c.contatos||[]).some(x => x.slice(0,10) === t) && !tasks.some(x => x.id === c.id)).forEach(c => tasks.push({k:'cli', id:c.id, t:`Retorno: ${c.nome}`, s:[P(c.produtoId).nome], done:true, cor:P(c.produtoId).cor}));
  atendDia(t).forEach(a => tasks.push({k:'at', id:a.id, t:a.titulo + (a.cliente ? ' · ' + a.cliente : ''), s:[a.inicio.slice(11,16), a.local||''], done: parseDT(endOf(a.inicio, a.duracao||60)) < now}));
  tarefasAtrasadas().forEach(x => tasks.push({k:'tar', id:x.id, t:x.titulo, s:[x.categoria, x.prioridade === 'alta' ? 'prioridade alta' : ''], done:false, late:true}));
  tarefasDia(t).forEach(x => tasks.push({k: x.tipo === 'compromisso' ? 'comp' : 'tar', id:x.id, t:x.titulo, s:[x.hora || (x.tipo === 'tarefa' ? 'Hoje' : ''), x.categoria, x.local || ''], done: x.tipo === 'tarefa' ? !!x.feitaEm : (x.hora ? parseDT(endOf(t + 'T' + x.hora, x.duracao || 60)) < now : false)}));
  tasks.push({k:'peso', t:'Registrar peso', s:[S.peso.items.length ? 'Último: ' + fmt(pesoSorted().slice(-1)[0].kg, 1) + ' kg' : 'Primeiro registro'], done:S.peso.items.some(p => p.data === t)});
  const rot = rotinasDe(t);
  if (rot.length) tasks.push({k:'treino', t:'Treino: ' + rot.map(r => r.nome).join(', '), s:[(rot[0].exercicios||[]).length + ' exercícios'], done:treinoFeito(t)});
  if (S.alimentacao.metas) { const sd = somaDia(t); tasks.push({k:'alim', t:'Bater os macros', s:[`${fmt(sd.k)} de ${fmt(metaKcal())} kcal`], done: sd.k >= metaKcal() * .9}); }
  if (livrosAtivos().length) tasks.push({k:'ler', t:'Ler: ' + livrosAtivos()[0].titulo, s:['Registre as páginas'], done:S.livros.log.some(l => l.data === t)});
  const ca = cursosAtivos()[0];
  if (ca) tasks.push({k:'curso', t:ca.nome, s:['Próxima etapa: ' + cursoProx(ca).nome], done:S.cursos.items.some(c => (c.etapas||[]).some(e => e.feitaEm === t))});

  const done = tasks.filter(x => x.done).length, tot = tasks.length, pct = tot ? done / tot : 0;
  const quentes = ativos().filter(c => c.temp === 'Quente').length;
  const atras = ativos().filter(c => c.lembrete && c.lembrete.slice(0,10) < t).length;
  const ps = pesoSorted(), last = ps[ps.length-1], d7 = pesoDelta(7);
  const sd = somaDia(t), gastoHoje = S.treinos.feitos.filter(f => f.data === t).reduce((a, f) => a + (f.kcal || 0), 0);

  const pend = tasks.filter(x => !x.done), feitas = tasks.filter(x => x.done);
  const taskRow = x => `<div class="row${x.done ? ' done' : ''}" data-flip="${x.k}${x.id||''}">
      ${x.k === 'cli' && !x.done ? `<button class="check" data-act="contato" data-id="${x.id}" aria-label="Marcar retorno feito">${'<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>'}</button>`
        : x.k === 'tar' ? `<button class="check${x.done ? ' on' : ''}" data-act="tarefaOk" data-id="${x.id}" aria-label="Concluir tarefa"><svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg></button>`
        : `<span class="check${x.done ? ' on' : ''}"><svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg></span>`}
      <button class="grow rowbtn" data-act="taskgo" data-k="${x.k}" data-id="${x.id||''}"><span class="grow"><span class="t">${esc(x.t)}</span>
      <span class="s">${x.cor ? `<i class="dot" style="background:${x.cor}"></i>` : ''}${x.s.filter(Boolean).map(s => typeof s === 'object' ? `<span class="${s.cls}">${esc(s.txt)}</span>` : `<span>${esc(s)}</span>`).join('<span>·</span>')}</span></span>
      ${x.late ? '<span class="pill err">Atrasado</span>' : ''}</button></div>`;

  // por produto
  const porProd = S.produtos.map(p => ({p, n: ativos().filter(c => c.produtoId === p.id).length})).filter(x => x.n).sort((a,b) => b.n - a.n);
  const maxP = Math.max(1, ...porProd.map(x => x.n));

  return head(longDate(now), `${saud}${nome ? ', ' + esc(nome) : ''}`) + `
  <section class="card rv"><div class="hero">
    ${ring(pct, 96, 10, 'dia', 'var(--ok)', `<div><b class="num" data-count="${Math.round(pct*100)}" data-k="diapct">0</b><b>%</b><span>do dia</span></div>`)}
    <div class="hero-txt"><div class="muted small">Seu dia</div><div class="big"><span class="num" data-count="${done}" data-k="diadone">0</span> de ${tot} feitos</div>
    <div class="small muted">${dueClientes().length} retornos · ${atendDia(t).length} atendimentos</div></div>
  </div></section>
  ${cardFrase()}
  <section class="grid2">
    <button class="card tap kpi rv" data-act="goclientes" data-v="quentes"><span class="lbl">Clientes quentes</span><span class="val num" data-count="${quentes}" data-k="kq">0</span><span class="delta ${atras ? 'down' : 'flat'}">${atras ? atras + ' atrasados' : 'Tudo em dia'}</span></button>
    <button class="card tap kpi rv" data-act="gocorpo" data-v="peso"><span class="lbl">Peso</span><span class="val num">${last ? `<span data-count="${last.kg}" data-dec="1" data-k="kp">0</span><small>kg</small>` : '—'}</span><span class="delta ${d7 == null ? 'flat' : d7 <= 0 ? 'up' : 'down'}">${d7 == null ? 'Registre hoje' : (d7 > 0 ? '+' : '') + fmt(d7, 1) + ' kg em 7 dias'}</span></button>
    <button class="card tap kpi rv" data-act="gocorpo" data-v="alimentacao"><span class="lbl">Calorias hoje</span><span class="val num"><span data-count="${sd.k}" data-k="kk">0</span><small>kcal</small></span>${gastoHoje ? `<span class="delta up">−${fmt(gastoHoje)} kcal no treino</span>` : ''}${S.alimentacao.metas ? hbar(sd.k / metaKcal(), 'kkb', sd.k > metaKcal() * 1.05 ? 'var(--warn)' : 'var(--ok)') : '<span class="delta flat">Defina as metas</span>'}</button>
    <button class="card tap kpi rv" data-act="goestudos" data-v="leitura"><span class="lbl">Livros em ${now.getFullYear()}</span><span class="val num"><span data-count="${lidosAno()}" data-k="kl">0</span><small>de ${S.livros.meta || 0}</small></span>${hbar(S.livros.meta ? lidosAno() / S.livros.meta : 0, 'klb')}</button>
  </section>

  ${cardCursos()}
  <section class="card rv"><h2>Para hoje · ${pend.length}</h2>
    ${pend.length ? `<div class="list">${pend.map(taskRow).join('')}</div>` : empty('check', 'Tudo feito por hoje', 'Os retornos de clientes e as rotinas do dia aparecem aqui.')}
  </section>
  ${feitas.length ? `<section class="card rv"><h2>Feitas · ${feitas.length}</h2><div class="list">${feitas.map(taskRow).join('')}</div></section>` : ''}
  ${cardEquipe()}
  ${cardVGV()}
  ${cardPorCorretor()}
  ${cardPorGerente()}
  ${porProd.length ? `<section class="card rv"><div class="sec-row"><h2>Clientes ativos por produto</h2></div><div class="funnel">${porProd.map((x, j) => `<button class="fstage" data-act="goprod" data-v="${x.p.id}" style="--j:${j}"><span class="nm">${esc(x.p.nome)}</span><span class="tr"><i style="background:${x.p.cor};transform:scaleX(0)" data-bar="${x.n / maxP}" data-k="pp${x.p.id}"></i></span><span class="ct num">${x.n}</span></button>`).join('')}</div></section>` : ''}
  `;
}

function cardCursos(){
  const itens = [...S.cursos.items].sort((a, b) => (!cursoProx(a)) - (!cursoProx(b)) || (a.prazo || '9999').localeCompare(b.prazo || '9999'));
  if (!itens.length) return `<section class="card rv"><div class="sec-row"><h2>Cursos</h2></div>${empty('cap', 'Nenhum curso em andamento', 'Cadastre o curso com as etapas e acompanhe o progresso por aqui.', `<button class="btn pri" data-act="novoCurso">${ic('plus','s')}Novo curso</button>`)}</section>`;
  const t = today(), ativos = itens.filter(c => cursoProx(c)), concl = itens.length - ativos.length;
  const etapasMes = S.cursos.items.reduce((a, c) => a + (c.etapas || []).filter(e => e.feitaEm && e.feitaEm.slice(0,7) === t.slice(0,7)).length, 0);
  return `<section class="card rv"><div class="sec-row"><h2>Cursos</h2><button class="link small" data-act="goestudos" data-v="cursos">Ver todos</button></div>
    <div class="small muted" style="margin:-4px 0 10px"><span class="num">${ativos.length}</span> em andamento · <span class="num">${concl}</span> ${concl === 1 ? 'concluído' : 'concluídos'} · <span class="num">${etapasMes}</span> ${etapasMes === 1 ? 'etapa' : 'etapas'} neste mês</div>
    <div class="list">${ativos.slice(0, 4).map(c => {
      const tot = c.etapas.length, fe = c.etapas.filter(e => e.feitaEm).length, pc = tot ? fe / tot : 0, nx = cursoProx(c), ni = c.etapas.indexOf(nx);
      const dias = c.prazo ? Math.round((parseD(c.prazo) - parseD(t)) / 864e5) : null;
      const falta = tot - fe, ritmo = dias != null && dias > 0 ? falta / Math.max(1, Math.ceil(dias / 7)) : null;
      return `<div class="row" data-flip="hc${c.id}">${ring(pc, 50, 6, 'hc' + c.id, 'var(--accent)', `<b class="num" style="font-size:12px">${fmt(pc*100)}%</b>`)}
        <button class="grow rowbtn" data-act="abrirCursoHoje" data-id="${c.id}" style="display:block;min-width:0"><span class="t" style="display:block">${esc(c.nome)}</span>
          <span class="s" style="display:block">Próxima: ${esc(nx.nome)}</span>
          <span class="s num" style="display:block">${falta} ${falta === 1 ? 'etapa restante' : 'etapas restantes'}${dias == null ? '' : dias < 0 ? ` · <span class="down">prazo passou ${ddmm(c.prazo)}</span>` : dias === 0 ? ' · <span class="down">prazo hoje</span>' : ` · ${dias} ${dias === 1 ? 'dia' : 'dias'} até ${ddmm(c.prazo)}`}</span></button>
        <button class="check" data-act="etapa" data-id="${c.id}" data-v="${ni}" aria-label="Concluir ${esc(nx.nome)}"><svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg></button></div>`; }).join('')}
      ${!ativos.length ? '<p class="small up" style="margin:0;font-weight:600">Todos os cursos concluídos. Hora de escolher o próximo.</p>' : ''}</div>
    ${ativos.length > 4 ? `<button class="link small" data-act="goestudos" data-v="cursos" style="margin-top:8px">+${ativos.length - 4} cursos</button>` : ''}
  </section>`;
}
/* ---------- VGV ---------- */
// Valor em R$ como o corretor digita: "450.000", "450 mil", "1,2 mi", "350k", "R$ 1.250.000,50", "350,000".
function parseBRL(t){
  const txt = String(t || '').toLowerCase();
  if (/-\s*\d/.test(txt)) return 0;                                    // valor negativo não existe
  const mult = /\bmi\b|\bmilh/.test(txt) ? 1e6 : /\bmil\b|\bk\b|\dk\b/.test(txt) ? 1e3 : 1;
  let v = txt.replace(/[^\d,.]/g, ''); if (!v) return 0;
  if (v.includes(',') && v.includes('.')) v = v.lastIndexOf(',') > v.lastIndexOf('.') ? v.replace(/\./g, '').replace(',', '.') : v.replace(/,/g, '');
  else if (v.includes(',')) v = /^\d{1,3}(,\d{3})+$/.test(v) && mult === 1 ? v.replace(/,/g, '') : v.replace(/,/g, '.');     // "350,000" = 350 mil
  else if (/^\d{1,3}(\.\d{3})+$/.test(v) && mult === 1) v = v.replace(/\./g, '');                                       // "450.000"
  else if ((v.match(/\./g) || []).length > 1) v = v.replace(/\.(?=.*\.)/g, '');                                          // "3.500.00" → 3500.00
  const n = parseFloat(v) * mult; return isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}
const brl = v => v.toLocaleString('pt-BR', {style:'currency', currency:'BRL', maximumFractionDigits:0});
const brlCurto = v => v >= 999500 ? 'R$ ' + fmt(v / 1e6, v >= 1e7 ? 1 : 2) + ' mi' : v >= 1e3 ? 'R$ ' + fmt(v / 1e3) + ' mil' : brl(v);
const dataVenda = c => c.vendaEm || ((c.historico || []).filter(h => h.para === 'Venda').map(h => ymd(new Date(h.em))).pop())  /* data local (SP), não a de UTC */ || (c.criado || '').slice(0,10);
function marcarVenda(c){ if (c.etapa === 'Venda') { if (!c.vendaEm) c.vendaEm = today(); } else delete c.vendaEm; }
// Único lugar que muda a etapa do funil: registra no histórico e acerta a data da venda.
function mudarEtapa(c, nova){
  if (!nova || c.etapa === nova) return false;
  (c.historico = c.historico || []).push({de: c.etapa || '', para: nova, em: new Date().toISOString()});
  c.etapa = nova; marcarVenda(c); return true;
}
function vgv(lista){
  const t = today(), mes = t.slice(0,7), ano = t.slice(0,4), vendas = lista.filter(c => c.etapa === 'Venda');
  const soma = arr => arr.reduce((a, c) => a + (+c.valor || 0), 0);
  return {previsto: soma(lista.filter(c => ATIVAS.includes(c.etapa))), semValor: lista.filter(c => ATIVAS.includes(c.etapa) && !c.valor).length,
    mes: soma(vendas.filter(c => dataVenda(c).slice(0,7) === mes)), ano: soma(vendas.filter(c => dataVenda(c).slice(0,4) === ano)), nMes: vendas.filter(c => dataVenda(c).slice(0,7) === mes).length};
}
// Comissão prevista: a mesma regra das vendas, aplicada aos clientes em andamento que já têm valor.
function comissaoPrevista(lista){
  const r = {venda: 0, coord: 0, ger: 0, total: 0, n: 0, semPct: new Set(), semProd: []};
  lista.filter(c => ATIVAS.includes(c.etapa) && +c.valor).forEach(c => { const x = comissaoVenda(c); r.venda += x.venda; r.coord += x.coord; r.ger += x.ger; r.total += x.total; if (x.total) r.n++;
    if (x.semPct) { if (S.produtos.some(p => p.id === c.produtoId)) r.semPct.add(P(c.produtoId).nome); else r.semProd.push(c); } });
  r.semPct = [...r.semPct]; return r;
}
const brlCent = v => v.toLocaleString('pt-BR', {style:'currency', currency:'BRL'});
function cardEquipe(){
  if (!equipe) return '';
  const mes = today().slice(0, 7), rows = equipe.membros.map(m => { const at = m.clientes.filter(c => ATIVAS.includes(c.etapa)), vm = m.clientes.filter(c => c.etapa === 'Venda' && dataVenda(c).slice(0, 7) === mes);
    return {m, n: at.length, q: at.filter(c => c.temp === 'Quente').length, prev: at.reduce((a, c) => a + (+c.valor || 0), 0), mes: vm.reduce((a, c) => a + (+c.valor || 0), 0), nv: vm.length}; });
  const tot = rows.reduce((a, r) => a + r.mes, 0);
  return `<section class="card rv"><div class="sec-row"><h2>Minha equipe</h2><span class="small muted num">${equipe.membros.length} ${equipe.membros.length === 1 ? 'corretor' : 'corretores'}</span></div>
    <div class="list">${rows.map(r => `<button type="button" class="row rowbtn" data-act="eqMembro" data-u="${esc(r.m.uid)}"><span class="avatar" style="width:32px;height:32px;font-size:12px">${esc(initials(r.m.nome))}</span><span class="grow" style="min-width:0"><span class="t" style="display:block">${esc(r.m.nome)}</span><span class="s">${r.m.ok ? `${r.n} ativos${r.q ? ' · ' + r.q + ' quentes' : ''} · previsto ${brlCurto(r.prev)}` : '<span class="down">sem acesso aos dados</span>'}</span></span><span style="text-align:right"><b class="num up" style="display:block">${brlCurto(r.mes)}</b><span class="small muted">${r.nv} no mês</span></span>${ic('chev','s chev')}</button>`).join('')}</div>
    ${equipe.faltando.length ? `<p class="small muted" style="margin:8px 0 0">Ainda não entraram no Foco: ${equipe.faltando.map(esc).join(', ')}</p>` : ''}
    <button type="button" class="link small" data-act="fechamentos" style="margin-top:8px">Gerência no mês: ${brlCent(tot * PCT_GER)} · ver fechamentos</button>
  </section>`;
}
function sheetEquipeMembro(id, q){
  const m = equipe && equipe.membros.find(x => x.uid === id); if (!m) return;
  ui.eqMembro = id; q = q || ''; const fe = ui.eqEtapa || 'ativos';
  let lista = m.clientes.filter(c => fe === 'ativos' ? ATIVAS.includes(c.etapa) : c.etapa === fe);
  if (q) lista = lista.filter(c => normNome(c.nome + ' ' + (c.fone || '') + ' ' + prodEq(m, c)).includes(normNome(q)));
  lista.sort((a, b) => ETAPAS.indexOf(b.etapa) - ETAPAS.indexOf(a.etapa) || a.nome.localeCompare(b.nome));
  const at = m.clientes.filter(c => ATIVAS.includes(c.etapa));
  openSheet(m.nome, `<div class="form">
    <div class="grid2"><div class="card kpi"><span class="lbl">Ativos</span><span class="val num">${at.length}</span><span class="delta flat">previsto ${brlCurto(at.reduce((a, c) => a + (+c.valor || 0), 0))}</span></div>
      <div class="card kpi"><span class="lbl">Vendas no ano</span><span class="val num up">${m.clientes.filter(c => c.etapa === 'Venda' && dataVenda(c).slice(0, 4) === today().slice(0, 4)).length}</span><span class="delta flat">${brlCurto(m.clientes.filter(c => c.etapa === 'Venda' && dataVenda(c).slice(0, 4) === today().slice(0, 4)).reduce((a, c) => a + (+c.valor || 0), 0))}</span></div></div>
    <select class="inp" data-act="eqEtapa"><option value="ativos"${fe === 'ativos' ? ' selected' : ''}>Em andamento (${at.length})</option>${ETAPAS.map(e => `<option value="${e}"${fe === e ? ' selected' : ''}>${e} (${m.clientes.filter(c => c.etapa === e).length})</option>`).join('')}</select>
    <input class="inp" id="eqBusca" placeholder="Buscar cliente" value="${esc(q)}" autocomplete="off">
    <div class="list" id="eqLista">${lista.length ? lista.map(c => `<button type="button" class="row rowbtn" data-act="eqCliente" data-u="${esc(m.uid)}" data-id="${esc(c.id)}"><span class="grow" style="min-width:0"><span class="t" style="display:block">${esc(c.nome)}${c.temp ? ` <span class="small ${c.temp === 'Quente' ? 'down' : 'muted'}">· ${esc(c.temp)}</span>` : ''}</span><span class="s">${esc(c.etapa || '')} · ${esc(prodEq(m, c))} · ${esc(corEq(m, c))}${c.lembrete ? ' · retorno ' + ddmm(c.lembrete.slice(0, 10)) : ''}</span></span><b class="num small">${c.valor ? brlCurto(+c.valor) : ''}</b>${ic('chev','s chev')}</button>`).join('') : '<span class="small muted">Nenhum cliente aqui.</span>'}</div>
    <p class="small muted" style="margin:0">Só visualização: quem altera os clientes é o próprio corretor.</p>
  </div>`);
  const b = $('#eqBusca'); if (b) b.addEventListener('input', () => { const v = b.value, pos = b.selectionStart; sheetEquipeMembro(id, v); const n = $('#eqBusca'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } });
  const sel = document.querySelector('[data-act="eqEtapa"]'); if (sel) sel.addEventListener('change', () => { ui.eqEtapa = sel.value; sheetEquipeMembro(id, $('#eqBusca') ? $('#eqBusca').value : ''); });
}
function sheetEquipeCliente(id, cid){
  const m = equipe && equipe.membros.find(x => x.uid === id), c = m && m.clientes.find(x => x.id === cid); if (!c) return;
  const fone = (c.fone || '').replace(/\D/g, ''), wa = fone ? 'https://wa.me/' + (fone.length <= 11 ? '55' + fone : fone) : '';
  const linha = (k, v) => v ? `<div class="row"><span class="grow small muted">${k}</span><span class="t" style="text-align:right;overflow-wrap:anywhere">${v}</span></div>` : '';
  openSheet(c.nome, `<div class="form">
    <div class="list">${linha('Corretor', esc(corEq(m, c)) + (corEq(m, c) !== primeiroNome(m.nome) ? ` <span class="small muted">(conta de ${esc(m.nome)})</span>` : ''))}${linha('Gerente', esc(c.gerente || ''))}${linha('Etapa', esc(c.etapa || ''))}${linha('Temperatura', esc(c.temp || ''))}${linha('Empreendimento', esc(prodEq(m, c)))}${linha('Unidade', esc(c.unidade || ''))}
      ${linha('Valor', c.valor ? brl(+c.valor) : '')}${linha('Venda em', c.etapa === 'Venda' ? ddmm(dataVenda(c)) : '')}${linha('Retorno', c.lembrete ? ddmm(c.lembrete.slice(0, 10)) + (c.lembrete.length > 10 ? ' ' + esc(c.lembrete.slice(11, 16)) : '') : '')}${linha('Telefone', esc(c.fone || ''))}</div>
    ${wa ? `<a class="btn sec wide" href="${wa}" target="_blank" rel="noopener" style="text-decoration:none">WhatsApp</a>` : ''}
    ${c.notas ? `<div class="card" style="box-shadow:none"><b>Notas</b><p class="small" style="white-space:pre-wrap;margin:6px 0 0">${esc(c.notas)}</p></div>` : ''}
    ${(c.historico || []).length ? `<div class="card" style="box-shadow:none"><b>Histórico do funil</b><div class="list" style="margin-top:6px">${c.historico.slice(-12).reverse().map(h => `<div class="row small"><span class="grow">${esc(h.de || '—')} → ${esc(h.para || '')}</span><span class="muted">${h.em ? ddmm(ymd(new Date(h.em))) : ''}</span></div>`).join('')}</div></div>` : ''}
    <button type="button" class="btn sec wide" data-act="eqMembro" data-u="${esc(m.uid)}">Voltar para ${esc(primeiroNome(m.nome))}</button>
  </div>`);
}
function cardVGV(){
  if (!S.clientes.length) return '';
  const v = vgv(S.clientes), mesNome = new Date().toLocaleDateString('pt-BR', {month:'long'});
  const porCor = S.corretores.map(b => ({b, ...vgv(S.clientes.filter(c => c.corretorId === b.id))})).filter(r => r.previsto || r.mes).sort((a, b) => (b.previsto + b.mes) - (a.previsto + a.mes));
  const max = Math.max(1, ...porCor.map(r => Math.max(r.previsto, r.mes)));
  return `<section class="card rv"><div class="sec-row"><h2>VGV</h2><button class="link small" data-act="fechamentos">Fechamentos por mês</button></div>
    <div class="grid2" style="gap:16px">
      <div class="kpi"><span class="lbl">Previsto em andamento</span><span class="val num vgv" data-count="${Math.round(v.previsto)}" data-k="vgvp" data-brl="1">${brlCurto(v.previsto)}</span><span class="delta flat">${v.semValor ? v.semValor + ' clientes sem valor' : 'Todos com valor'}</span></div>
      <div class="kpi"><span class="lbl">Efetuado em ${mesNome}</span><span class="val num vgv up" data-count="${Math.round(v.mes)}" data-k="vgvm" data-brl="1">${brlCurto(v.mes)}</span><span class="delta flat">${v.nMes} ${v.nMes === 1 ? 'venda' : 'vendas'} · ano ${brlCurto(v.ano)}</span></div>
    </div>
    ${porCor.length ? `<div class="funnel" style="margin-top:16px">${porCor.map((r, j) => `<button class="fstage vg" data-act="goclientes" data-v="${r.b.id}" style="--j:${j}"><span class="nm">${esc(r.b.nome)}</span>
      <span class="tr2"><span class="tr"><i style="transform:scaleX(0)" data-bar="${r.previsto / max}" data-k="vp${r.b.id}"></i></span><span class="tr"><i style="background:var(--ok);transform:scaleX(0)" data-bar="${r.mes / max}" data-k="vm${r.b.id}"></i></span></span>
      <span class="ct num small">${brlCurto(r.previsto)}<br><span class="up">${brlCurto(r.mes)}</span></span></button>`).join('')}</div>
      <div class="legend small muted"><span><i style="background:var(--accent)"></i>Previsto</span><span><i style="background:var(--ok)"></i>Efetuado no mês</span></div>` : ''}
  </section>`;
}
/* ---------- fechamentos por mês ---------- */
const MESES_LONGO = ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
const nomeMes = ym => { const [y, m] = ym.split('-').map(Number); return MESES_LONGO[m - 1] + ' de ' + y; };
// Soma meses a uma data AAAA-MM-DD sem pular mês: 31/01 + 1 mês = 28/02 (ou 29 no bissexto).
function somaMesesData(data, n){
  const [y, m, d] = data.split('-').map(Number), alvo = new Date(y, m - 1 + n, 1);
  const ultimo = new Date(alvo.getFullYear(), alvo.getMonth() + 1, 0).getDate();
  return ymd(new Date(alvo.getFullYear(), alvo.getMonth(), Math.min(d, ultimo)));
}
const REPETICOES = {1: 13, 7: 11, 14: 5, 30: 5}; // repetir a cada N dias → quantas cópias criar
const somaMes = (ym, n) => { const [y, m] = ym.split('-').map(Number), d = new Date(y, m - 1 + n, 1); return d.getFullYear() + '-' + pad(d.getMonth() + 1); };
const vendas = () => CLI().filter(c => c.etapa === 'Venda');
// Comissão do dono do app numa venda: venda própria = 40% do % que a incorporadora paga; produto da coordenação = 0,2% do VGV.
const PCT_VENDA = 0.4, PCT_COORD = 0.002;
// "Eu" e qualquer corretor cadastrado com o seu próprio nome (ex.: "Franco", "Augusto Franco") contam como venda sua.
function nomeEhMeu(nome){
  const n = normNome(nome); if (!n) return false;
  const meus = new Set([normNome(B('eu').nome), normNome(me && me.displayName), ...String((me && me.displayName) || '').split(/\s+/).filter(w => w.length > 2).map(normNome)]);
  meus.delete(''); return meus.has(n) || [...meus].some(m => m.length > 5 && n.length > 5 && (m.includes(n) || n.includes(m)));
}
function souEu(id){ return (id || 'eu') === 'eu' || nomeEhMeu(B(id).nome); }
/* ---------- gerente: equipe de corretores (cada um com conta própria no Foco) ---------- */
// O administrador define em Ajustes quem é gerente de quem (coleção equipes/{email do gerente}).
// O gerente lê, só para ver, os clientes, produtos e corretores de cada corretor da equipe; ganha 0,5% do VGV vendido por eles.
const PCT_GER = 0.005;
let equipe = null;            // null = não é gerente; {membros:[{uid,email,nome,clientes,produtos,corretores,ok}], faltando:[emails]}
async function carregarEquipe(){
  if (!me || !me.email) return;
  try {
    const d = await fdb.doc('equipes/' + me.email.toLowerCase()).get();
    const emails = d.exists && Array.isArray(d.data().corretores) ? d.data().corretores.filter(e => typeof e === 'string').map(e => e.toLowerCase()) : [];
    if (!emails.length) { if (equipe) { equipe = null; render(false); } return; }
    await loadDirectory();
    const porEmail = {}; Object.entries(people).forEach(([id, pp]) => { if (pp && pp.email) porEmail[pp.email.toLowerCase()] = id; });
    const faltando = emails.filter(e => !porEmail[e]);
    const membros = await Promise.all(emails.filter(e => porEmail[e]).map(async email => {
      const id = porEmail[email], m = {uid: id, email, nome: (people[id] && people[id].nome) || email.split('@')[0], clientes: [], produtos: [], corretores: [], ok: true};
      await Promise.all(['clientes', 'produtos', 'corretores'].map(k => fdb.doc(`users/${id}/dados/${k}`).get()
        .then(s => { const v = s.exists ? s.data().v : null; if (Array.isArray(v)) m[k] = v.filter(x => x && typeof x === 'object'); })
        .catch(() => { m.ok = false; })));
      return m;
    }));
    equipe = {membros: membros.sort((a, b) => a.nome.localeCompare(b.nome)), faltando};
    render(false);
  } catch(e) { /* sem acesso à equipe: segue como corretor normal */ }
}
const primeiroNome = n => String(n || '').split(/\s+/)[0];
const prodEq = (m, c) => (m.produtos.find(p => p.id === c.produtoId) || {}).nome || c.produtoNome || 'Sem produto';
const corEq = (m, c) => { const id = c.corretorId || 'eu'; if (id === 'eu') return primeiroNome(m.nome); return (m.corretores.find(b => b.id === id) || {}).nome || c.corretorNome || primeiroNome(m.nome); };
// Todos os clientes da equipe; o mesmo cliente em duas contas (compartilhado) conta uma vez só.
function clientesEquipe(){
  if (!equipe) return [];
  const vistos = new Set(), out = [];
  equipe.membros.forEach(m => m.clientes.forEach(c => { const k = normNome(c.nome) + '|' + (+c.valor || 0) + '|' + (c.etapa === 'Venda' ? dataVenda(c) : ''); if (vistos.has(k)) return; vistos.add(k); out.push({c, m}); }));
  return out;
}
const doMeuTime = x => !x.c.gerente || nomeEhMeu(x.c.gerente);   // cliente com outro gerente na ficha não entra
const vendasEquipe = () => clientesEquipe().filter(x => x.c.etapa === 'Venda' && doMeuTime(x)).map(x => Object.assign({}, x, {c: Object.assign({}, x.c, {valor: (+x.c.valor || 0) * parteNossa(x.c)})}));
const gerPrevista = () => clientesEquipe().filter(x => ATIVAS.includes(x.c.etapa) && doMeuTime(x)).reduce((a, x) => a + (+x.c.valor || 0), 0) * PCT_GER;
function comPrevComGer(){ const cp = comissaoPrevista(CLI()), eq = equipe ? gerPrevista() : 0; cp.ger += eq; cp.total += eq; return cp; }
const temGerencia = () => !!equipe || S.clientes.some(c => nomeEhMeu(c.gerente));
// Venda dividida com outra imobiliária: a comissão (venda, coordenação e gerência) vale só sobre a nossa parte.
const parteNossa = c => c && c.etapa === 'Venda' && c.parceria && +c.parceriaPct > 0 && +c.parceriaPct < 100 ? +c.parceriaPct / 100 : 1;
const pctBR = n => String(n).replace('.', ',');
function comissaoVenda(c){
  const v = (+c.valor || 0) * parteNossa(c), p = P(c.produtoId), minha = !c._recebido && souEu(c.corretorId);
  const venda = minha && p.comissao ? v * p.comissao / 100 * PCT_VENDA : 0, coord = p.coord ? v * PCT_COORD : 0, ger = nomeEhMeu(c.gerente) ? v * PCT_GER : 0;
  const parte = parteNossa(c), cheia = parte < 1 ? (venda + coord + ger) / parte : venda + coord + ger;
  return {venda, coord, ger, total: venda + coord + ger, parte, cheia, minha, pct: p.comissao || 0, semPct: minha && !p.comissao, semValor: (minha || p.coord) && !v};
}
function sheetFechamentos(ym){
  ym = ym || ui.fechMes || today().slice(0, 7); ui.fechMes = ym;
  const todas = vendas(), doMes = todas.filter(c => dataVenda(c).slice(0, 7) === ym).sort((a, b) => dataVenda(b).localeCompare(dataVenda(a)));
  const soma = arr => arr.reduce((a, c) => a + (+c.valor || 0), 0);
  const total = soma(doMes), ant = soma(todas.filter(c => dataVenda(c).slice(0, 7) === somaMes(ym, -1)));
  const ticket = doMes.length ? total / doMes.length : 0;
  const meses = [...Array(12)].map((_, i) => somaMes(ym, i - 11)), porMes = meses.map(m => soma(todas.filter(c => dataVenda(c).slice(0, 7) === m)));
  const nPorMes = meses.map(m => todas.filter(c => dataVenda(c).slice(0, 7) === m).length);
  const maxM = Math.max(1, ...porMes);
  const ano = ym.slice(0, 4), totAno = soma(todas.filter(c => dataVenda(c).slice(0, 4) === ano)), nAno = todas.filter(c => dataVenda(c).slice(0, 4) === ano).length;
  const agrupar = keyFn => { const g = {}; doMes.forEach(c => { const k = keyFn(c); g[k] = g[k] || {n: 0, v: 0}; g[k].n++; g[k].v += +c.valor || 0; }); return Object.entries(g).sort((a, b) => b[1].v - a[1].v || b[1].n - a[1].n); };
  const porCor = agrupar(c => c._recebido ? (c.corretorNome || 'Parceiro') : B(c.corretorId).nome), porProd = agrupar(c => P(c.produtoId).nome);
  const barras = (lista) => { const mx = Math.max(1, ...lista.map(([, x]) => x.v || x.n)); return `<div class="funnel">${lista.map(([k, x], j) => `<div class="fstage" style="--j:${j};grid-template-columns:110px 1fr auto"><span class="nm">${esc(k)}</span><span class="tr"><i style="transform:scaleX(0)" data-bar="${(x.v || x.n) / mx}" data-k="fx${ym}${j}${esc(k)}"></i></span><span class="ct num small" style="text-align:right">${x.n} · ${brlCurto(x.v)}</span></div>`).join('')}</div>`; };
  const dif = ant ? (total - ant) / ant : null;
  const vEq = equipe ? vendasEquipe() : [], gMes = vEq.filter(x => dataVenda(x.c).slice(0, 7) === ym).sort((a, b) => dataVenda(b.c).localeCompare(dataVenda(a.c)));
  const comGEq = gMes.reduce((a, x) => a + (+x.c.valor || 0), 0) * PCT_GER, comGEqAno = vEq.filter(x => dataVenda(x.c).slice(0, 4) === ym.slice(0, 4)).reduce((a, x) => a + (+x.c.valor || 0), 0) * PCT_GER;
  const coms = doMes.map(comissaoVenda), comV = coms.reduce((a, x) => a + x.venda, 0), comC = coms.reduce((a, x) => a + x.coord, 0);
  const nGerMes = gMes.length + coms.filter(x => x.ger).length, comG = comGEq + coms.reduce((a, x) => a + x.ger, 0), comT = comV + comC + comG, temGer = temGerencia();
  const semPct = [...new Set(doMes.filter((c, i) => coms[i].semPct).map(c => P(c.produtoId).nome))];
  const cAno = todas.filter(c => dataVenda(c).slice(0, 4) === ano).map(comissaoVenda), comAno = cAno.reduce((a, x) => a + x.total, 0) + comGEqAno, comGAno = comGEqAno + cAno.reduce((a, x) => a + x.ger, 0);
  const comAnoV = cAno.reduce((a, x) => a + x.venda, 0), comAnoC = cAno.reduce((a, x) => a + x.coord, 0);
  const prevAno = ano === today().slice(0, 4) ? comPrevComGer() : null;
  const brlC = v => v.toLocaleString('pt-BR', {style:'currency', currency:'BRL'});
  const W = 340, H = 150, base = 116, bw = 20, gap = (W - 12 * bw) / 13;
  openSheet('Fechamentos', `<div class="form fech">
    <div class="sec-row"><button type="button" class="round ghost" data-act="fechMes" data-v="${somaMes(ym, -1)}" aria-label="Mês anterior">${ic('left','s')}</button>
      <b style="font-size:18px">${(t => t[0].toUpperCase() + t.slice(1))(nomeMes(ym))}</b>
      <button type="button" class="round ghost" data-act="fechMes" data-v="${somaMes(ym, 1)}" aria-label="Próximo mês" ${ym >= today().slice(0, 7) ? 'disabled style="opacity:.35"' : ''}>${ic('chev','s')}</button></div>
    <div class="grid2"><div class="card kpi"><span class="lbl">VGV fechado</span><span class="val num up" style="font-size:26px">${brlCurto(total)}</span><span class="delta ${dif == null ? 'flat' : dif >= 0 ? 'up' : 'down'}">${dif == null ? (ant === 0 && total ? 'mês anterior sem vendas' : '—') : (dif >= 0 ? '+' : '') + fmt(dif * 100) + '% vs. mês anterior'}</span></div>
      <div class="card kpi"><span class="lbl">Vendas</span><span class="val num">${doMes.length}</span><span class="delta flat">ticket médio ${brlCurto(ticket)}</span></div></div>
    <div class="card"><div class="sec-row"><h2 style="margin:0">Sua comissão</h2><b class="num up" style="font-size:22px">${brlC(comT)}</b></div>
      <div class="list" style="margin-top:8px"><div class="row"><span class="grow"><span class="t">Vendas próprias</span><span class="s">40% do percentual do empreendimento</span></span><b class="num">${brlC(comV)}</b></div>
      <div class="row"><span class="grow"><span class="t">Coordenação</span><span class="s">0,2% do VGV dos seus empreendimentos</span></span><b class="num">${brlC(comC)}</b></div>
      ${temGer ? `<div class="row"><span class="grow"><span class="t">Gerência</span><span class="s">0,5% do VGV das vendas que você gerencia · ${nGerMes} ${nGerMes === 1 ? 'venda' : 'vendas'}</span></span><b class="num">${brlC(comG)}</b></div>` : ''}</div>
      ${(dv => dv.length ? `<div class="row" style="border-top:1px solid var(--line, rgba(128,128,128,.2));margin-top:4px;padding-top:8px"><span class="grow"><span class="t" style="color:var(--warn)">÷ Vendas divididas com outra imobiliária · ${dv.length}</span><span class="s">Comissão cheia ${brlC(dv.reduce((a, x) => a + x.cheia, 0))} → sua parte ${brlC(dv.reduce((a, x) => a + x.total, 0))} · ${[...new Set(doMes.filter((c, i) => coms[i].parte < 1).map(c => c.parceria))].map(esc).join(', ')}</span></span></div>` : '')(coms.filter(x => x.parte < 1 && x.total))}
      ${semPct.length ? `<p class="small down" style="margin:8px 0 0">Falta o % de comissão em: ${semPct.map(esc).join(', ')}. Coloque em Ajustes → Produtos.</p>` : ''}</div>
    ${(cp => cp.total || cp.semPct.length || cp.semProd.length ? `<div class="card"><div class="sec-row"><h2 style="margin:0">Comissão prevista</h2><b class="num" style="font-size:22px">${brlC(cp.total)}</b></div>
      <p class="small muted" style="margin:6px 0 0">Clientes em andamento no funil, com valor preenchido · ${cp.n} ${cp.n === 1 ? 'negócio' : 'negócios'}</p>
      <div class="list" style="margin-top:8px"><div class="row"><span class="grow"><span class="t">Vendas próprias</span></span><b class="num">${brlC(cp.venda)}</b></div>
      <div class="row"><span class="grow"><span class="t">Coordenação</span></span><b class="num">${brlC(cp.coord)}</b></div>
      ${temGerencia() ? `<div class="row"><span class="grow"><span class="t">Gerência</span><span class="s">0,5% do VGV em andamento que você gerencia</span></span><b class="num">${brlC(cp.ger)}</b></div>` : ''}
      ${(() => { const fim = comissaoPrevista(CLI().filter(c => ['Crédito aprovado','Proposta','Documentação','Contrato emitido'].includes(c.etapa))); return fim.total ? `<div class="row"><span class="grow"><span class="t">Na reta final</span><span class="s">Crédito aprovado, proposta, documentação e contrato</span></span><b class="num up">${brlC(fim.total)}</b></div>` : ''; })()}</div>
      ${cp.semPct.length ? `<p class="small down" style="margin:8px 0 0">Sem % de comissão: ${cp.semPct.map(esc).join(', ')}. Coloque em Ajustes → Produtos.</p>` : ''}
      ${cp.semProd.length ? `<p class="small down" style="margin:8px 0 0">Fora da conta por estar sem empreendimento: ${cp.semProd.map(c => `<button type="button" class="link small" data-act="abrirCliente" data-id="${c.id}" style="color:inherit;text-decoration:underline">${esc(c.nome)} (${brlCurto(+c.valor)})</button>`).join(', ')}. Escolha o empreendimento no cliente.</p>` : ''}</div>` : '')(comPrevComGer())}
    <div class="card"><h2>Últimos 12 meses</h2><svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="VGV fechado por mês">
      ${meses.map((m, i) => { const h = Math.max(porMes[i] ? 3 : 0, base * porMes[i] / maxM), x = gap + i * (bw + gap), sel = m === ym;
        return `<g class="fech-bar" data-act="fechMes" data-v="${m}" style="cursor:pointer"><rect x="${x - gap / 2}" y="0" width="${bw + gap}" height="${H}" fill="transparent"/><rect class="vb${sel ? ' today' : ''}" x="${x}" y="${base - h}" width="${bw}" height="${Math.max(h, .5)}" rx="5" style="--j:${i};transform:scaleY(0);${sel ? '' : 'opacity:.45'}" data-vbar="1" data-k="fm${m}${porMes[i]}"/>
          ${nPorMes[i] ? `<text x="${x + bw / 2}" y="${base - h - 5}" text-anchor="middle" style="font-size:10px">${nPorMes[i]}</text>` : ''}<text x="${x + bw / 2}" y="${H - 14}" text-anchor="middle" style="${sel ? 'fill:var(--fg);font-weight:700' : ''}">${MES[+m.slice(5) - 1].slice(0, 1).toUpperCase()}</text>${m.slice(5) === '01' || i === 0 ? `<text x="${x + bw / 2}" y="${H - 1}" text-anchor="middle" style="font-size:9px">${m.slice(2, 4)}</text>` : ''}</g>`; }).join('')}
    </svg><div class="small muted">Número acima da barra: vendas no mês. Toque numa barra para ver o mês.</div></div>
    ${doMes.length ? `<div class="card"><h2>Por corretor</h2>${barras(porCor)}</div><div class="card"><h2>Por produto</h2>${barras(porProd)}</div>
    <div class="card"><h2>Vendas do mês · ${doMes.length}</h2><div class="list">${doMes.map((c, i) => `<button type="button" class="row rowbtn" data-act="abrirCliente" data-id="${c.id}"><span class="dot" style="background:${P(c.produtoId).cor};width:10px;height:10px"></span><span class="grow" style="min-width:0"><span class="t" style="display:block">${esc(c.nome)}</span><span class="s">${ddmm(dataVenda(c))} · ${esc(P(c.produtoId).nome)}${c.unidade ? ' · ' + esc(c.unidade) : ' · <span class="down">unidade não informada</span>'} · ${esc(c._recebido ? (c.corretorNome || 'Parceiro') : B(c.corretorId).nome)}${parteNossa(c) < 1 ? `<span style="display:block;color:var(--warn)">÷ dividida com ${esc(c.parceria)} · nossa parte ${pctBR(c.parceriaPct)}%</span>` : ''}</span></span><span style="text-align:right"><b class="num" style="display:block">${c.valor ? brlCurto(+c.valor) : '<span class="small muted">sem valor</span>'}</b>${(x => (x.venda ? `<span class="small up num" style="display:block">40% de ${String(x.pct).replace(".", ",")}% · ${brlC(x.venda)}</span>` : '') + (x.coord ? `<span class="small up num" style="display:block">coord. 0,2% · ${brlC(x.coord)}</span>` : '') + (x.ger ? `<span class="small up num" style="display:block">gerência 0,5% · ${brlC(x.ger)}</span>` : '') + (x.semPct ? '<span class="small down" style="display:block">sem % no produto</span>' : '') + (x.parte < 1 && x.total ? `<span class="small num" style="display:block;color:var(--warn)">cheia ${brlC(x.cheia)} → sua parte ${pctBR(c.parceriaPct)}% = ${brlC(x.total)}</span>` : '') + (!x.total && !x.semPct && c.valor ? '<span class="small muted" style="display:block">sem comissão para você</span>' : ''))(coms[i])}</span></button>`).join('')}</div></div>`
      : `<div class="card">${empty('chart', 'Nenhuma venda em ' + nomeMes(ym), 'Quando um cliente vai para a etapa Venda, ele entra no fechamento do mês da data da venda.')}</div>`}
    ${equipe && gMes.length ? `<div class="card"><h2>Vendas da equipe · ${gMes.length}</h2><div class="list">${gMes.map(({c, m}) => `<button type="button" class="row rowbtn" data-act="eqCliente" data-u="${esc(m.uid)}" data-id="${esc(c.id)}"><span class="grow" style="min-width:0"><span class="t" style="display:block">${esc(c.nome)}</span><span class="s">${ddmm(dataVenda(c))} · ${esc(prodEq(m, c))}${c.unidade ? ' · ' + esc(c.unidade) : ''} · ${esc(corEq(m, c))}</span></span><span style="text-align:right"><b class="num" style="display:block">${c.valor ? brlCurto(+c.valor) : '<span class="small muted">sem valor</span>'}</b>${c.valor ? `<span class="small up num">gerência ${brlC(+c.valor * PCT_GER)}</span>` : ''}</span></button>`).join('')}</div></div>` : ''}
    <div class="card"><h2>Total de ${ano}</h2>
      <div class="grid2"><div class="kpi"><span class="lbl">VGV fechado</span><span class="val num" style="font-size:24px;white-space:nowrap">${brlCurto(totAno)}</span><span class="delta flat">${nAno} ${nAno === 1 ? 'venda' : 'vendas'}</span></div>
        <div class="kpi"><span class="lbl">Comissão</span><span class="val num up" style="font-size:24px;white-space:nowrap">${brl(comAno)}</span><span class="delta flat">venda ${brl(comAnoV)} · coord. ${brl(comAnoC)}${temGer ? ' · gerência ' + brl(comGAno) : ''}</span></div></div>
      ${prevAno && prevAno.total ? `<div class="list" style="margin-top:10px"><div class="row"><span class="grow"><span class="t">Comissão prevista</span><span class="s">${prevAno.n} ${prevAno.n === 1 ? 'negócio' : 'negócios'} em andamento</span></span><b class="num">${brlC(prevAno.total)}</b></div>
        <div class="row"><span class="grow"><span class="t">Fechada + prevista</span></span><b class="num up">${brlC(comAno + prevAno.total)}</b></div></div>` : ''}</div>
  </div>`);
  animate($('#sheetBody'));
}
function cardPorGerente(){
  const at = ativos(), mes = today().slice(0, 7), vm = CLI().filter(c => c.etapa === 'Venda' && dataVenda(c).slice(0, 7) === mes);
  if (!at.concat(vm).some(c => c.gerente)) return '';
  const g = {}, linha = c => { const nome = (c.gerente || '').trim(), k = normNome(nome) || '~'; return g[k] = g[k] || {nome: nome || 'Sem gerente', n: 0, q: 0, m: 0, f: 0, v: 0, feito: 0}; };
  at.forEach(c => { const r = linha(c); r.n++; r.v += +c.valor || 0;
    if (c.temp === 'Quente') r.q++; else if (c.temp === 'Morno') r.m++; else if (c.temp === 'Frio') r.f++; });
  vm.forEach(c => { linha(c).feito += +c.valor || 0; });
  const mesNome = new Date().toLocaleDateString('pt-BR', {month:'long'});
  const rows = Object.entries(g).sort((a, b) => (a[0] === '~') - (b[0] === '~') || b[1].n - a[1].n).map(x => x[1]);
  const max = Math.max(1, ...rows.map(r => r.n)), seg = (v, cls) => v ? `<i class="${cls}" style="flex:${v}"></i>` : '';
  return `<section class="card rv"><div class="sec-row"><h2>Clientes ativos por gerente</h2><span class="small muted num">${at.length} no total</span></div>
    <div class="funnel">${rows.map((r, j) => `<div class="fstage cor" style="--j:${j}" aria-label="${esc(r.nome)}: ${r.n} clientes">
      <span class="nm">${esc(r.nome)}${nomeEhMeu(r.nome) ? ' <span class="small muted">(você)</span>' : ''}</span>
      <span class="tr"><span class="stk" style="transform:scaleX(0)" data-bar="${r.n / max}" data-k="bg${j}${esc(normNome(r.nome))}">${seg(r.q, 'tq')}${seg(r.m, 'tm')}${seg(r.f, 'tf')}${seg(r.n - r.q - r.m - r.f, 'tn')}</span></span>
      <span class="ct num">${r.n}</span></div>
      <div class="small" style="display:flex;column-gap:14px;row-gap:2px;flex-wrap:wrap;margin:-2px 0 10px"><span class="muted">Previsto <b class="num" style="color:var(--fg)">${brlCurto(r.v)}</b></span><span class="muted">Feito no mês <b class="num up">${brlCurto(r.feito)}</b></span></div>`).join('')}</div>
    <div class="legend small muted"><span><i class="tq"></i>Quente</span><span><i class="tm"></i>Morno</span><span><i class="tf"></i>Frio</span></div>
  </section>`;
}
function cardPorCorretor(){
  const at = ativos(); if (!at.length) return '';
  const rows = S.corretores.map(b => { const cs = at.filter(c => c.corretorId === b.id); return {b, n: cs.length, q: cs.filter(c => c.temp === 'Quente').length, m: cs.filter(c => c.temp === 'Morno').length, f: cs.filter(c => c.temp === 'Frio').length,
    atr: cs.filter(c => c.lembrete && c.lembrete.slice(0,10) < today()).length}; }).filter(r => r.n).sort((a, b) => b.n - a.n);
  const max = Math.max(1, ...rows.map(r => r.n));
  const seg = (v, n, cls) => v ? `<i class="${cls}" style="flex:${v}"></i>` : '';
  return `<section class="card rv"><div class="sec-row"><h2>Clientes ativos por corretor</h2><span class="small muted num">${at.length} no total</span></div>
    <div class="funnel">${rows.map((r, j) => `<button class="fstage cor" data-act="goclientes" data-v="${r.b.id}" style="--j:${j}" aria-label="${esc(r.b.nome)}: ${r.n} clientes">
      <span class="nm">${esc(r.b.nome)}${r.atr ? ` <span class="down small" title="atrasados">· ${r.atr}</span>` : ''}</span>
      <span class="tr"><span class="stk" style="transform:scaleX(0)" data-bar="${r.n / max}" data-k="bc${r.b.id}">${seg(r.q, r.n, 'tq')}${seg(r.m, r.n, 'tm')}${seg(r.f, r.n, 'tf')}</span></span>
      <span class="ct num">${r.n}</span></button>`).join('')}</div>
    <div class="legend small muted"><span><i class="tq"></i>Quente</span><span><i class="tm"></i>Morno</span><span><i class="tf"></i>Frio</span><span class="down">· atrasados</span></div>
  </section>`;
}

/* ================= CLIENTES ================= */
function viewClientes(){
  const fc = ui.clientesFiltroCor, fp = ui.clientesFiltroProd, fe = ui.clientesEtapa;
  let base = CLI().filter(c => (fc === 'todos' || (fc === 'quentes' ? c.temp === 'Quente' && ATIVAS.includes(c.etapa) : fc === 'recebidos' ? c._recebido : fc === 'meusComp' ? !!c.shareId : fc === 'semGer' ? !c.gerente && c.etapa !== 'Perdido' : c.corretorId === fc)) && (fp === 'todos' || c.produtoId === fp));
  const counts = ETAPAS.map(e => base.filter(c => c.etapa === e).length), maxC = Math.max(1, ...counts);
  let list = fe ? base.filter(c => c.etapa === fe) : base.filter(c => ATIVAS.includes(c.etapa));
  const t = today();
  list.sort((a, b) => {
    const la = a.lembrete || '9999', lb = b.lembrete || '9999';
    return la < lb ? -1 : la > lb ? 1 : a.nome.localeCompare(b.nome);
  });
  const conv = base.length ? counts[VI] / base.length : 0;
  const chips = [['todos','Todos'],['quentes','Quentes'], ...(recebidos.length ? [['recebidos','Compartilhados comigo']] : []), ...(S.clientes.some(c => c.shareId) ? [['meusComp','Que compartilhei']] : []), ...((n => n ? [['semGer', `⚠︎ Sem gerente · ${n}`]] : [])(CLI().filter(c => !c.gerente && ATIVAS.includes(c.etapa)).length)), ...S.corretores.map(c => [c.id, c.nome])];
  const vf = vgv(base);
  return head(`${ativos().length} ativos · VGV ${brlCurto(vf.previsto)}`, 'Clientes', addBtn('novoCliente', 'Novo cliente')) + `
  <button class="card tap rv fech-atalho" data-act="fechamentos">${ic('chart','s')}<span class="grow"><b>Fechamentos por mês</b><span class="small muted" style="display:block">${(n => n ? `${n} ${n === 1 ? 'venda' : 'vendas'} em ${new Date().toLocaleDateString('pt-BR', {month:'long'})} · ${brlCurto(vgv(CLI()).mes)}` : 'Vendas, VGV, corretores e produtos de cada mês')(vgv(CLI()).nMes)}</span></span>${ic('chev','s chev')}</button>
  <div class="chips rv">${chips.map(([k,l]) => `<button class="chip${fc === k ? ' on' : ''}" data-act="fcor" data-v="${k}">${esc(l)}</button>`).join('')}</div>
  <div class="rv"><label class="sr" for="fProd">Produto</label><select class="inp" id="fProd" data-change="fprod"><option value="todos">Todos os produtos</option>${prodOptions(fp)}</select></div>
  <section class="card rv"><div class="sec-row"><h2>Funil</h2>${fe ? `<button class="link" data-act="fetapa" data-v="">Limpar</button>` : `<span class="small muted">Conversão <b class="num">${fmt(conv*100)}%</b></span>`}</div>
    <div class="funnel${fe ? ' filtering' : ''}">${ETAPAS.map((e, j) => `<button class="fstage${fe === e ? ' on' : ''}" data-act="fetapa" data-v="${e}" style="--j:${j}"><span class="nm">${e}</span><span class="tr"><i style="${e === 'Venda' ? 'background:var(--ok);' : e === 'Perdido' ? 'background:var(--fg2);' : ''}transform:scaleX(0)" data-bar="${counts[j] / maxC}" data-k="fn${j}"></i></span><span class="ct num" >${counts[j]}</span></button>`).join('')}</div>
  </section>
  <div class="sec-row rv" style="padding:4px 2px 0"><span class="sec-title" style="margin:0">${fe ? esc(fe) : 'Em andamento'} · ${list.length}</span></div>
  ${list.length ? list.map(c => clienteCard(c, t)).join('') : `<section class="card rv">${empty('clientes', CLI().length ? 'Nenhum cliente neste filtro' : 'Seus clientes quentes ficam aqui', S.clientes.length ? 'Troque o corretor, o produto ou a etapa.' : 'Cadastre o cliente com produto, corretor, etapa e a data do retorno.', `<button class="btn pri" data-act="novoCliente">${ic('plus','s')}Novo cliente</button>`)}</section>`}
  `;
}
function clienteCard(c){
  const p = P(c.produtoId), w = whenLabel(c.lembrete), idx = ETAPAS.indexOf(c.etapa);
  const pillCls = c.etapa === 'Venda' ? 'ok' : c.etapa === 'Perdido' ? '' : 'blue';
  return `<button class="card tap ccard rv" data-act="abrirCliente" data-id="${esc(c.id)}" data-flip="c${esc(c.id)}">
    <div class="top"><div class="grow" style="min-width:0;text-align:left"><div class="nm">${esc(c.nome)}</div>
      <div class="meta small muted" style="margin-top:4px"><i class="dot" style="background:${p.cor}"></i>${esc(p.nome)}<span>·</span>${esc(B(c.corretorId).nome)}${c.gerente ? `<span>·</span>ger. ${esc(c.gerente)}` : ''}</div></div>
      <span class="when ${w.cls}">${esc(w.txt)}</span></div>
    <div class="meta"><span class="pill ${pillCls}">${esc(c.etapa)}${c.etapa === 'Venda' && c.unidade ? ' · ' + esc(c.unidade) : ''}</span>${parteNossa(c) < 1 ? `<span class="pill" style="color:var(--warn)">÷ ${esc(c.parceria)} · ${pctBR(c.parceriaPct)}%</span>` : ''}<span class="pill"><span class="temp-${esc(c.temp)}">●</span>${esc(c.temp)}</span>${!c.gerente && c.etapa !== 'Perdido' ? '<span class="pill" style="color:var(--warn);background:color-mix(in srgb, var(--warn) 16%, transparent)">⚠︎ Sem gerente</span>' : ''}${c.valor ? `<span class="pill num">${brlCurto(+c.valor)}</span>` : ''}${c._recebido ? `<span class="pill blue">${ic('users2','s')}de ${esc(((people[c._dono] || {}).nome || 'parceiro').split(' ')[0])}</span>` : c.shareId ? `<span class="pill blue">${ic('users2','s')}compartilhado</span>` : ''}</div>
    ${idx >= 0 && idx <= VI ? `<div class="hbar"><i style="transform:scaleX(0);${c.etapa === 'Venda' ? 'background:var(--ok)' : ''}" data-bar="${(idx + 1) / (VI + 1)}" data-k="cb${c.id}"></i></div>` : ''}
  </button>`;
}

/* ================= AGENDA ================= */
/* ---------- tarefas e compromissos pessoais ---------- */
const CATS_TAREFA = ['Trabalho','Equipe','Pessoal','Saúde','Estudos','Casa','Finanças'];
const tarefasDia = dia => (S.tarefas || []).filter(x => x.data === dia).sort((a, b) => (a.hora || '').localeCompare(b.hora || ''));
const tarefasAtrasadas = () => (S.tarefas || []).filter(x => x.tipo === 'tarefa' && !x.feitaEm && x.data < today()).sort(byKey('data'));
function viewAgenda(){
  const sel = ui.agendaDia, t = today();
  const d = parseD(sel), off = (d.getDay() + 6) % 7, ini = addDays(sel, -off);
  const days = [...Array(7)].map((_, i) => addDays(ini, i));
  const marks = new Set([...atend.filter(a => a.status !== 'cancelado').map(a => a.inicio.slice(0,10)), ...ativos().filter(c => c.lembrete).map(c => c.lembrete.slice(0,10)), ...(S.tarefas || []).map(x => x.data)]);
  const items = [];
  atendDia(sel).forEach(a => items.push({tipo:'a', hora:a.inicio.slice(11,16), a}));
  ativos().filter(c => c.lembrete && c.lembrete.slice(0,10) === sel).forEach(c => items.push({tipo:'r', hora:c.lembrete.slice(11,16), c}));
  tarefasDia(sel).forEach(x => items.push({tipo: x.tipo === 'compromisso' ? 'c' : 't', hora: x.hora || '', x}));
  if (sel === t) tarefasAtrasadas().forEach(x => items.push({tipo:'t', hora:'', x, atrasada:true}));
  const g = gcache[sel], uids = new Set(atend.map(a => a.iCalUID).filter(Boolean)), cids = new Set([...S.clientes.map(c => c.calEventId), ...(S.tarefas || []).map(x => x.calEventId)].filter(Boolean));
  if (Array.isArray(g)) g.filter(e => !uids.has(e.iCalUID) && !cids.has(e.id)).forEach(e => items.push({tipo:'g', hora:e.start.dateTime ? localDT(new Date(e.start.dateTime)).slice(11,16) : '', e}));
  items.sort((a, b) => (a.hora || '00:00').localeCompare(b.hora || '00:00'));
  const titleD = parseD(sel);
  const label = sel === t ? 'Hoje' : sel === addDays(t,1) ? 'Amanhã' : DOW[titleD.getDay()] + ', ' + titleD.getDate() + ' de ' + MES[titleD.getMonth()];

  const row = it => {
    if (it.tipo === 'a') { const a = it.a, fim = endOf(a.inicio, a.duracao || 60);
      return `<button class="evt rowbtn" style="display:grid" data-act="abrirAtend" data-id="${esc(a.id)}" data-flip="a${esc(a.id)}"><div class="tm num">${esc(it.hora)}<small>${esc(fim.slice(11,16))}</small></div>
        <div class="bd"><div class="t" style="font-weight:600">${esc(a.titulo)}${a.cliente ? ' · ' + esc(a.cliente) : ''}${a.status === 'realizado' ? ' <span class="pill ok">efetuada</span>' : ''}</div>
        <div class="s small muted">${[a.produto, a.local].filter(Boolean).map(esc).join(' · ')}</div>
        <div class="faces">${(a.participantes||[]).map(u => face(u)).join('')}</div></div></button>`; }
    if (it.tipo === 't') { const x = it.x;
      return `<div class="evt tk${x.feitaEm ? ' done' : ''}" data-flip="t${x.id}"><div class="tm num">${x.hora || (it.atrasada ? '<span class="down">' + ddmm(x.data) + '</span>' : 'Dia')}<small>${it.atrasada ? 'atrasada' : 'tarefa'}</small></div>
        <div class="bd" style="display:flex;gap:10px;align-items:flex-start"><button class="check${x.feitaEm ? ' on' : ''}" data-act="tarefaOk" data-id="${x.id}" aria-label="Concluir tarefa"><svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg></button>
        <button class="grow rowbtn" data-act="abrirTarefa" data-id="${x.id}" style="display:block;min-width:0"><span class="t" style="display:block;font-weight:600">${esc(x.titulo)}</span><span class="s small muted">${[x.categoria, x.prioridade === 'alta' ? 'prioridade alta' : '', x.notas].filter(Boolean).map(esc).join(' · ')}</span></button></div></div>`; }
    if (it.tipo === 'c') { const x = it.x;
      return `<button class="evt cp rowbtn" style="display:grid" data-act="abrirTarefa" data-id="${x.id}" data-flip="t${x.id}"><div class="tm num">${x.hora || 'Dia'}<small>${x.hora ? endOf(x.data + 'T' + x.hora, x.duracao || 60).slice(11,16) : 'todo'}</small></div>
        <div class="bd"><div class="t" style="font-weight:600">${esc(x.titulo)}</div><div class="s small muted">${['Compromisso', x.categoria, x.local].filter(Boolean).map(esc).join(' · ')}</div></div></button>`; }
    if (it.tipo === 'r') { const c = it.c;
      return `<button class="evt r rowbtn" style="display:grid" data-act="abrirCliente" data-id="${esc(c.id)}"><div class="tm num">${esc(it.hora)}<small>retorno</small></div>
        <div class="bd"><div class="t" style="font-weight:600">${esc(c.nome)}</div><div class="s small muted">${esc(P(c.produtoId).nome)} · ${esc(c.etapa)} · ${esc(B(c.corretorId).nome)}</div></div></button>`; }
    const e = it.e;
    return `<a class="evt g" href="${esc(e.htmlLink)}" target="_blank" rel="noopener" style="color:inherit;text-decoration:none"><div class="tm num">${it.hora || 'Dia'}<small>${e.end && e.end.dateTime ? localDT(new Date(e.end.dateTime)).slice(11,16) : 'todo'}</small></div>
      <div class="bd"><div class="t" style="font-weight:600">${esc(e.summary || '(sem título)')}</div><div class="s small muted">Google Agenda${e.location ? ' · ' + esc(e.location) : ''}</div></div></a>`;
  };
  return head(`Semana de ${ddmm(ini)}`, 'Agenda', addBtn('novoAgenda', 'Adicionar na agenda')) + `
  <section class="card rv">
    <div class="sec-row" style="margin-bottom:10px"><button class="round ghost" data-act="semana" data-v="-7" aria-label="Semana anterior">${ic('left','s')}</button>
      <b>${MES[parseD(ini).getMonth()]} ${parseD(ini).getFullYear()}</b>
      <button class="round ghost" data-act="semana" data-v="7" aria-label="Próxima semana">${ic('chev','s')}</button></div>
    <div class="week">${days.map(x => { const dd = parseD(x); return `<button class="wd${x === t ? ' today' : ''}${x === sel ? ' sel' : ''}" data-act="dia" data-v="${x}"><span class="l">${DOW1[dd.getDay()]}</span><span class="n num">${dd.getDate()}</span><span class="m${marks.has(x) ? ' on' : ''}"></span></button>`; }).join('')}</div>
  </section>
  ${hasTok() ? '' : `<div class="banner rv">${ic('agenda')}<div class="grow"><b>Conecte o Google Agenda</b><br><span class="muted">Para ver seus compromissos e enviar convites dos atendimentos.</span></div><button class="mini" data-act="conectarAgenda">Conectar</button></div>`}
  <section class="card rv"><div class="sec-row"><h2>${esc(label)}</h2>${g === 'loading' ? '<span class="small muted">Carregando agenda…</span>' : g === 'err' ? '<button class="link small" data-act="recarregarDia">Tentar de novo</button>' : ''}</div>
    ${items.length ? `<div class="list">${items.map(row).join('')}</div>` : empty('agenda', 'Dia livre', 'Adicione uma visita, um compromisso ou uma tarefa para este dia.', `<button class="btn pri" data-act="novoAgenda">${ic('plus','s')}Adicionar</button>`)}
  </section>`;
}
function face(u){
  const p = people[u] || {}; const nm = p.nome || p.email || '?';
  return `<span class="avatar" title="${esc(nm)}">${p.foto ? `<img src="${esc(p.foto)}" alt="" referrerpolicy="no-referrer">` : esc(initials(nm))}</span>`;
}

/* ================= CORPO ================= */
function viewCorpo(){
  const sub = ui.corpo;
  const act = sub === 'peso' ? '' : addBtn(sub === 'treino' ? 'novaRotina' : 'novaRefeicao', sub === 'treino' ? 'Nova rotina' : 'Nova refeição');
  let body = '';
  if (sub === 'peso') body = corpoPeso(); else if (sub === 'treino') body = corpoTreino(); else body = corpoAlim();
  return head('Peso, treino e alimentação', 'Corpo', act) + `<div class="rv">${seg('subcorpo', [['peso','Peso'],['treino','Treino'],['alimentacao','Alimentação']], sub)}</div>` + body;
}
function lineChart(pts, goal, key){
  const W = 340, H = 160, L = 36, R = 12, T = 14, Bt = 24;
  if (pts.length < 2) return `<div class="empty">${ic('corpo')}<b>${pts.length ? 'Falta pouco para o gráfico' : 'Sem registros ainda'}</b><p>Com dois registros a linha de evolução aparece aqui.</p></div>`;
  const vals = pts.map(p => p.v).concat(goal != null ? [goal] : []);
  let mn = Math.min(...vals), mx = Math.max(...vals); const padv = Math.max(.5, (mx - mn) * .15); mn -= padv; mx += padv;
  const t0 = parseD(pts[0].d).getTime(), t1 = parseD(pts[pts.length-1].d).getTime() || t0 + 1;
  const x = d => L + (W - L - R) * ((parseD(d).getTime() - t0) / Math.max(1, t1 - t0));
  const y = v => T + (H - T - Bt) * (1 - (v - mn) / (mx - mn));
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.d).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const area = path + `L${x(pts[pts.length-1].d).toFixed(1)},${H - Bt}L${x(pts[0].d).toFixed(1)},${H - Bt}Z`;
  const ticks = [0, .5, 1].map(k => mn + (mx - mn) * k);
  const lp = pts[pts.length-1];
  const sig = pts.map(p => p.d + p.v).join('|');
  return `<div class="chartwrap"><svg class="chart" viewBox="0 0 ${W} ${H}" data-pts='${esc(JSON.stringify(pts.map(p => [x(p.d), y(p.v), p.v, p.d])))}'>
    <g class="grid">${ticks.map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${fmt(v, 1)}</text>`).join('')}</g>
    ${goal != null ? `<line class="goal" x1="${L}" x2="${W - R}" y1="${y(goal)}" y2="${y(goal)}"/><text class="tag" x="${W - R}" y="${y(goal) - 5}" text-anchor="end" style="fill:var(--ok)">meta ${fmt(goal, 1)}</text>` : ''}
    <path class="ar" d="${area}"/><path class="ln" d="${path}" data-draw="${esc(sig)}" data-k="${key}"/>
    <circle class="pt" cx="${x(lp.d)}" cy="${y(lp.v)}" r="5"/>
    <text x="${L}" y="${H - 6}">${ddmm(pts[0].d)}</text><text x="${W - R}" y="${H - 6}" text-anchor="end">${ddmm(lp.d)}</text>
  </svg><div class="tip"></div></div>`;
}
function bindCharts(root){
  root.querySelectorAll('svg[data-pts]').forEach(svg => {
    const pts = JSON.parse(svg.dataset.pts), tip = svg.parentNode.querySelector('.tip');
    const move = ev => {
      const r = svg.getBoundingClientRect(), sx = (ev.clientX - r.left) / r.width * 340;
      let best = pts[0]; pts.forEach(p => { if (Math.abs(p[0] - sx) < Math.abs(best[0] - sx)) best = p; });
      tip.style.left = (best[0] / 340 * r.width) + 'px'; tip.style.top = (best[1] / 160 * r.height) + 'px';
      tip.textContent = `${fmt(best[2], 1)} kg · ${ddmm(best[3])}`; tip.style.opacity = 1;
    };
    svg.addEventListener('pointermove', move); svg.addEventListener('pointerdown', move);
    svg.addEventListener('pointerleave', () => tip.style.opacity = 0);
  });
}
function corpoPeso(){
  const s = pesoSorted(), last = s[s.length-1], t = today();
  const per = ui.pesoPeriodo, cut = per ? addDays(t, -per) : '0000';
  const pts = s.filter(p => p.data >= cut).map(p => ({d:p.data, v:+p.kg}));
  const d7 = pesoDelta(7), d30 = pesoDelta(30), meta = S.peso.meta;
  const hoje = s.find(p => p.data === t);
  return `
  <section class="card rv"><div class="sec-row"><div class="kpi"><span class="lbl">Peso atual</span><span class="val num" style="font-size:44px">${last ? `<span data-count="${last.kg}" data-dec="1" data-k="pa">0</span><small>kg</small>` : '—'}</span></div>
    ${meta ? `<div class="kpi" style="text-align:right"><span class="lbl">Meta</span><span class="val num" style="font-size:22px">${fmt(meta, 1)}<small>kg</small></span>${last ? `<span class="delta flat">faltam ${fmt(Math.abs(last.kg - meta), 1)} kg</span>` : ''}</div>` : `<button class="mini" data-act="metas">Definir meta</button>`}</div>
    <div class="btnrow small" style="margin-top:6px;gap:16px">${[['7 dias', d7], ['30 dias', d30]].map(([l, d]) => `<span class="${d == null ? 'flat' : d <= 0 ? 'up' : 'down'}" style="font-weight:600">${d == null ? '—' : (d > 0 ? '+' : '') + fmt(d, 1) + ' kg'} <span class="muted" style="font-weight:500">${l}</span></span>`).join('')}</div>
  </section>
  <section class="card rv"><form class="form" data-form="peso"><div class="f2">
    <div class="field"><label for="pesoKg">Peso de hoje (kg)</label><input class="inp num" id="pesoKg" type="number" inputmode="decimal" step="0.1" min="20" max="400" placeholder="${last ? fmt(last.kg, 1).replace(',', '.') : '80.0'}" value="${hoje ? hoje.kg : ''}" required></div>
    <div class="field"><label for="pesoData">Data</label><input class="inp" id="pesoData" type="date" value="${t}" max="${t}" required></div></div>
    <button class="btn pri wide">${hoje ? 'Atualizar registro de hoje' : 'Registrar peso'}</button></form></section>
  <section class="card rv"><div class="sec-row" style="margin-bottom:10px"><h2 style="margin:0">Evolução</h2></div>
    <div style="margin-bottom:12px">${seg('pesoPer', [['7','7 d'],['30','30 d'],['90','90 d'],['0','Tudo']], String(per))}</div>
    ${lineChart(pts, meta, 'peso' + per)}</section>
  ${s.length ? `<section class="card rv"><h2>Registros</h2><div class="list">${[...s].reverse().slice(0, 12).map((p, i, arr) => { const prev = arr[i+1]; const df = prev ? +(p.kg - prev.kg).toFixed(1) : null;
    return `<div class="row" data-flip="p${p.data}"><div class="grow"><div class="t num">${fmt(p.kg, 1)} kg</div><div class="s">${parseD(p.data).toLocaleDateString('pt-BR', {weekday:'short', day:'2-digit', month:'short'})}</div></div>
    ${df == null ? '' : `<span class="small ${df <= 0 ? 'up' : 'down'}" style="font-weight:600">${df > 0 ? '+' : ''}${fmt(df, 1)}</span>`}
    <button class="round ghost" data-act="delPeso" data-v="${p.data}" aria-label="Apagar registro">${ic('trash','s')}</button></div>`; }).join('')}</div></section>` : ''}`;
}
function corpoTreino(){
  const t = today(), d = parseD(t), off = (d.getDay() + 6) % 7, ini = addDays(t, -off);
  const week = [...Array(7)].map((_, i) => addDays(ini, i));
  const rot = rotinasDe(t), feitosHoje = S.treinos.feitos.filter(f => f.data === t);
  const n30 = new Set(S.treinos.feitos.filter(f => f.data > addDays(t, -30)).map(f => f.data)).size;
  const kcal7 = S.treinos.feitos.filter(f => f.data > addDays(t, -7)).reduce((a, f) => a + (f.kcal || 0), 0);
  const semana = week.filter(x => treinoFeito(x)).length, plano = week.filter(x => rotinasDe(x).length).length;
  const hist = S.treinos.feitos.filter(f => f.duracao).slice(-8).reverse();
  const outras = S.treinos.rotinas.filter(r => !rot.includes(r));
  const rotCard = r => { const exs = exerciciosDoDia(r, t).map(parseEx), alt = (ajusteDia(t) || {}).ex && ajusteDia(t).ex[r.id], feita = feitosHoje.find(f => f.rotinaId === r.id);
    return `<div class="rot-hoje"><div class="sec-row"><b style="font-size:20px">${esc(r.nome)}</b>${feita ? `<span class="pill ok">${feita.duracao ? mmss(feita.duracao * 1000) + ' · ' + fmt(feita.kcal) + ' kcal' : 'feito'}</span>` : `<span class="small muted">${(m => { const tp = exs.filter(e => e.tipo === "tempo"), ms = m.length; return [ms && `${ms} ${ms === 1 ? "exercício" : "exercícios"} · ${m.reduce((a, e) => a + e.series, 0)} séries`, tp.length && tp.map(e => e.min + " min").join(" + ")].filter(Boolean).join(" · "); })(exs.filter(e => e.tipo !== "tempo"))}</span>`}</div>
      <div class="list" style="margin:6px 0 12px">${exs.map(e => `<div class="row" style="padding:8px 0"><span class="grow">${esc(e.nome)}</span><span class="small muted num">${e.tipo === 'tempo' ? e.min + ' min' : `${e.series}×${e.faixa || e.reps}`}${e.kg ? ' · ' + fmt(e.kg, e.kg % 1 ? 1 : 0) + ' kg' : ''}${e.descanso ? ' · ' + e.descanso + ' s' : ''}</span></div>`).join('') || '<p class="muted small">Sem exercícios cadastrados.</p>'}</div>
      ${sessao && sessao.rotinaId === r.id ? `<button class="btn pri wide" data-act="retomarTreino">${ic('dumbbell','s')}Voltar ao treino · ${mmss(tempoAtivo(sessao))}</button>`
        : `<button class="btn ${feita ? 'sec' : 'pri'} wide btn-iniciar" data-act="iniciarTreino" data-id="${r.id}">${ic('dumbbell','s')}${feita ? 'Treinar de novo' : 'Iniciar treino'}</button>`}
      <div class="btnrow" style="margin-top:8px;justify-content:space-between">${alt ? '<span class="pill warn">alterado para hoje</span>' : '<span></span>'}<button class="link small" data-act="abrirDia" data-v="${t}">Alterar treino de hoje</button></div>
      ${r.notas ? `<details class="ts-notas" style="margin-top:8px"><summary>Orientações</summary><p>${esc(r.notas).replace(/\n/g, '<br>')}</p></details>` : ''}</div>`; };
  return `
  ${sessao ? `<button class="banner rv ativo-treino" data-act="retomarTreino">${ic('dumbbell')}<div class="grow" style="text-align:left"><b>Treino em andamento: ${esc(sessao.nome)}</b><br><span class="muted small">${feitasSeries(sessao)} de ${totSeries(sessao)} séries · toque para voltar</span></div>${ic('chev','s')}</button>` : ''}
  <section class="card rv"><div class="sec-row" style="margin-bottom:12px"><h2 style="margin:0">Esta semana</h2><span class="small muted"><b class="num">${semana}</b> de ${plano || 0} planejados</span></div>
    <div class="week">${week.map(x => { const dd = parseD(x); return `<button class="wd${x === t ? ' today' : ''}${treinoFeito(x) ? ' done' : ''}" data-act="abrirDia" data-v="${x}" aria-label="Treino de ${DOW[dd.getDay()]}, ${ddmm(x)}"><span class="l">${DOW1[dd.getDay()]}</span><span class="n num">${dd.getDate()}</span><span class="m${rotinasDe(x).length ? ' on' : ''}"></span></button>`; }).join('')}</div>
    <p class="small muted" style="margin:10px 0 0">Toque num dia para ver o treino, trocar a rotina, alterar os exercícios daquele dia ou marcar como feito.</p>
  </section>
  <section class="card rv"><h2>Treino de hoje</h2>
    ${rot.length ? rot.map(rotCard).join('<hr class="sep">')
      : empty('dumbbell', 'Descanso hoje', S.treinos.rotinas.length ? 'Nenhuma rotina marcada para hoje. Quer treinar mesmo assim? Escolha abaixo.' : 'Monte suas rotinas com séries, repetições e carga.', S.treinos.rotinas.length ? '' : `<div class="btnrow"><button class="btn pri" data-act="novaRotina">${ic('plus','s')}Nova rotina</button><button class="btn sec" data-act="importTreino">Importar arquivo</button></div>`)}
    ${outras.length ? `<div class="field" style="margin-top:14px"><label>${rot.length ? 'Ou treinar outra rotina' : 'Treinar uma rotina'}</label><div class="chips" style="flex-wrap:wrap">${outras.map(r => `<button class="chip" data-act="iniciarTreino" data-id="${r.id}">${ic('dumbbell','s')} ${esc(r.nome)}</button>`).join('')}</div></div>` : ''}
  </section>
  <section class="grid2"><div class="card kpi rv"><span class="lbl">Treinos em 30 dias</span><span class="val num" data-count="${n30}" data-k="t30">0</span></div>
    <div class="card kpi rv"><span class="lbl">Gasto em 7 dias</span><span class="val num"><span data-count="${kcal7}" data-k="tk7">0</span><small>kcal</small></span></div></section>
  ${hist.length ? `<section class="card rv"><h2>Últimos treinos</h2><div class="list">${hist.map(f => `<div class="row"><div class="grow"><div class="t">${esc(f.nome || 'Treino')}</div><div class="s num">${parseD(f.data).toLocaleDateString('pt-BR', {weekday:'short', day:'2-digit', month:'short'})} · ${mmss(f.duracao * 1000)} · ${f.series} séries${f.volume ? ' · ' + fmt(f.volume) + ' kg' : ''}</div></div><b class="num">${fmt(f.kcal)}</b><span class="small muted">kcal</span><button class="round ghost" data-act="delTreinoFeito" data-v="${f.inicio}" aria-label="Apagar registro">${ic('trash','s')}</button></div>`).join('')}</div></section>` : ''}
  ${S.treinos.orientacoes ? `<section class="card rv"><details class="ts-notas"><summary><b>Orientações do plano</b></summary><p>${esc(S.treinos.orientacoes).replace(/\n/g, '<br>')}</p></details><button class="link small" data-act="editOrient" style="margin-top:6px">Editar</button></section>` : ''}
  <button class="card rv row rowbtn" data-act="bxAbrir" style="width:100%;text-align:left"><div class="grow"><div class="t">Biblioteca de exercícios</div><div class="s">1.324 exercícios com GIF e passo a passo</div></div>${ic('chev','s chev')}</button>
  ${S.treinos.rotinas.length ? `<section class="card rv"><div class="sec-row"><h2>Rotinas</h2><button class="link small" data-act="importTreino">Importar de arquivo</button></div><div class="list">${S.treinos.rotinas.map(r => `<button class="row rowbtn" data-act="editRotina" data-id="${r.id}"><div class="grow"><div class="t">${esc(r.nome)}</div><div class="s">${(r.dias||[]).length ? [...r.dias].sort((a,b) => ((a+6)%7) - ((b+6)%7)).map(i => DOW[i]).join(', ') : 'Sem dia fixo'} · ${(r.exercicios||[]).length} exercícios · descanso ${r.descanso || 60} s</div></div>${ic('chev','s chev')}</button>`).join('')}</div></section>` : ''}`;
}
function corpoAlim(){
  const t = today(), sd = somaDia(t), m = S.alimentacao.metas;
  if (!m) return `<section class="card rv">${empty('food', 'Defina suas metas de macros', 'Proteína, carboidrato e gordura por dia. As calorias são calculadas a partir delas.', `<button class="btn pri" data-act="metas">Definir metas</button>`)}</section>` + mealsList(t);
  const mk = metaKcal();
  const macro = (l, v, mv, k, cor) => `<div class="macro"><div class="top"><span>${l}</span><span class="num"><b>${fmt(v)}</b> / ${fmt(mv)} g</span></div>${hbar(mv ? v / mv : 0, k, cor)}</div>`;
  const days = [...Array(7)].map((_, i) => addDays(t, i - 6)), kc = days.map(d => somaDia(d).k);
  const top = Math.max(mk, ...kc) * 1.1 || 1, W = 340, H = 140, base = 112;
  const bw = 30, gap = (W - 7 * bw) / 8;
  return `
  <section class="card rv"><div class="hero">${ring(sd.k / mk, 116, 12, 'kcal', sd.k > mk * 1.05 ? 'var(--warn)' : 'var(--ok)', `<div><b class="num" data-count="${sd.k}" data-k="kc2">0</b><span>de ${fmt(mk)} kcal</span></div>`)}
    <div class="grow" style="display:grid;gap:12px;min-width:0">${macro('Proteína', sd.p, m.p, 'mp', 'var(--accent)')}${macro('Carboidrato', sd.c, m.c, 'mc', 'var(--warn)')}${macro('Gordura', sd.g, m.g, 'mg', 'var(--ok)')}</div></div>
    <div class="btnrow" style="margin-top:14px"><button class="btn sec" data-act="metas">Metas</button><button class="btn pri" data-act="novaRefeicao">${ic('plus','s')}Refeição</button></div>
  </section>
  <section class="card rv"><h2>Últimos 7 dias</h2><svg class="chart" viewBox="0 0 ${W} ${H}">
    <line class="goal" x1="0" x2="${W}" y1="${base - base * mk / top}" y2="${base - base * mk / top}"/>
    ${days.map((d, i) => { const h = base * kc[i] / top, xx = gap + i * (bw + gap); return `<rect class="vb${d === t ? ' today' : ''}" x="${xx}" y="${base - Math.max(h, 0)}" width="${bw}" height="${Math.max(h, .5)}" rx="7" style="--j:${i};transform:scaleY(0)" data-vbar="1" data-k="kb${d}${kc[i]}"/><text x="${xx + bw/2}" y="${H - 8}" text-anchor="middle">${DOW1[parseD(d).getDay()]}</text>${kc[i] ? `<text class="tag" x="${xx + bw/2}" y="${base - h - 6}" text-anchor="middle" style="font-size:10px">${kc[i] >= 1000 ? fmt(kc[i]/1000, 1) + 'k' : kc[i]}</text>` : ''}`; }).join('')}
  </svg><div class="small muted">Linha verde: meta de ${fmt(mk)} kcal</div></section>` + mealsList(t);
}
function mealsList(t){
  const r = refeicoesDe(t);
  return `<section class="card rv"><h2>Refeições de hoje</h2>${r.length ? `<div class="list">${r.map(x => `<div class="row" data-flip="m${x.id}"><div class="grow"><div class="t">${esc(x.nome)}</div><div class="s num">${x.itens && x.itens.length ? esc(x.itens.map(i => i.nome).join(', ')) + '<br>' : ''}P ${fmt(x.p)} · C ${fmt(x.c)} · G ${fmt(x.g)}</div></div><b class="num">${fmt(mealKcal(x))}</b><span class="small muted">kcal</span><button class="round ghost" data-act="delRefeicao" data-id="${x.id}" aria-label="Apagar refeição">${ic('trash','s')}</button></div>`).join('')}</div>` : empty('food', 'Nenhuma refeição hoje', 'Busque os alimentos e a quantidade. As calorias e os macros são calculados sozinhos.', `<button class="btn pri" data-act="novaRefeicao">${ic('plus','s')}Refeição</button>`)}</section>`;
}

/* ================= ESTUDOS ================= */
function viewEstudos(){
  const sub = ui.estudos;
  return head('Leitura e cursos', 'Estudos', addBtn(sub === 'leitura' ? 'novoLivro' : 'novoCurso', sub === 'leitura' ? 'Novo livro' : 'Novo curso'))
    + `<div class="rv">${seg('subestudos', [['leitura','Leitura'],['cursos','Cursos']], sub)}</div>` + (sub === 'leitura' ? estLeitura() : estCursos());
}
function estLeitura(){
  const ano = today().slice(0,4), lid = lidosAno(), meta = S.livros.meta || 0;
  const ativos = livrosAtivos(), feitos = S.livros.items.filter(l => l.concluidoEm).sort((a,b) => b.concluidoEm.localeCompare(a.concluidoEm));
  const pag30 = S.livros.log.filter(l => l.data > addDays(today(), -30)).reduce((a, l) => a + (+l.n || 0), 0);
  return `
  <section class="card tap rv" data-act="metas"><div class="hero">${ring(meta ? lid / meta : 0, 96, 10, 'livros', 'var(--accent)', `<div><b class="num" data-count="${lid}" data-k="la">0</b><span>de ${meta}</span></div>`)}
    <div class="hero-txt"><div class="muted small">Meta de ${ano}</div><div class="big">${lid === 1 ? '1 livro lido' : lid + ' livros lidos'}</div><div class="small muted"><span class="num" data-count="${pag30}" data-k="p30">0</span> páginas nos últimos 30 dias</div></div></div></section>
  ${ativos.length ? ativos.map(l => { const pc = l.paginas ? l.lidas / l.paginas : 0;
    return `<section class="card rv livro" data-flip="l${l.id}"><button class="rowbtn" data-act="editLivro" data-id="${l.id}" style="align-items:flex-start">${capaHTML(l, 64)}<div class="grow" style="min-width:0"><div style="font-size:17px;font-weight:600">${esc(l.titulo)}</div><div class="small muted">${esc(l.autor || '')}${l.prazo ? ' · até ' + ddmm(l.prazo) : ''}</div>
        <div class="small muted num" style="margin-top:6px">${fmt(l.lidas)} de ${fmt(l.paginas)} páginas${l.capitulos ? ` · cap. ${l.capLidos || 0} de ${l.capitulos}` : ''}</div></div><b class="num" style="font-size:20px">${fmt(pc * 100)}%</b></button>
      <div style="margin:12px 0 0">${hbar(pc, 'lb' + l.id)}</div>
      <div class="btnrow" style="margin-top:12px">${l.capitulos ? `<button class="mini" data-act="cap" data-id="${l.id}">+1 capítulo</button>` : ''}<button class="mini" data-act="pag" data-id="${l.id}" data-v="10">+10 pág.</button><button class="mini" data-act="pag" data-id="${l.id}" data-v="25">+25 pág.</button><button class="mini" data-act="pagCustom" data-id="${l.id}">Outro valor</button></div></section>`; }).join('')
    : `<section class="card rv">${empty('book', 'Nenhum livro em andamento', 'Adicione o livro com o total de páginas e acompanhe o progresso.', `<button class="btn pri" data-act="novoLivro">${ic('plus','s')}Novo livro</button>`)}</section>`}
  ${feitos.length ? `<section class="card rv"><h2>Concluídos</h2><div class="list">${feitos.map(l => `<button class="row rowbtn" data-act="editLivro" data-id="${l.id}">${l.capa ? capaHTML(l, 36) : '<span class="check on"><svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg></span>'}<div class="grow"><div class="t">${esc(l.titulo)}</div><div class="s">${esc(l.autor || '')} · ${ddmm(l.concluidoEm)}/${l.concluidoEm.slice(2,4)}</div></div></button>`).join('')}</div></section>` : ''}`;
}
function estCursos(){
  const items = S.cursos.items;
  if (!items.length) return `<section class="card rv">${empty('cap', 'Nenhum curso cadastrado', 'Cadastre o curso com as etapas (módulos, aulas, provas) e marque cada uma ao concluir.', `<button class="btn pri" data-act="novoCurso">${ic('plus','s')}Novo curso</button>`)}</section>`;
  return items.map(c => {
    const tot = (c.etapas||[]).length, fe = (c.etapas||[]).filter(e => e.feitaEm).length, pc = tot ? fe / tot : 0, nx = cursoProx(c), open = ui.cursoAberto === c.id;
    return `<section class="card rv" data-flip="cu${c.id}"><button class="rowbtn" data-act="toggleCurso" data-id="${c.id}" style="align-items:flex-start">
      ${ring(pc, 54, 6, 'cu' + c.id, pc >= 1 ? 'var(--ok)' : 'var(--accent)', `<b class="num" style="font-size:13px">${fmt(pc*100)}%</b>`)}
      <div class="grow" style="min-width:0"><div style="font-size:17px;font-weight:600">${esc(c.nome)}</div><div class="small muted">${[c.plataforma, c.prazo ? 'até ' + ddmm(c.prazo) : ''].filter(Boolean).map(esc).join(' · ')}</div>
      <div class="small" style="margin-top:6px">${nx ? `Próxima: <b>${esc(nx.nome)}</b>` : '<span class="up" style="font-weight:600">Curso concluído</span>'}</div></div>
      <span class="small muted num">${fe}/${tot}</span></button>
      ${open ? `<div class="steps" style="margin-top:10px"><div class="list">${(c.etapas||[]).map((e, i) => `<div class="row"><button class="check${e.feitaEm ? ' on' : ''}" data-act="etapa" data-id="${c.id}" data-v="${i}" aria-label="Marcar etapa"><svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg></button><div class="grow"><div class="t" style="font-weight:500${e.feitaEm ? ';color:var(--fg2)' : ''}">${esc(e.nome)}</div>${e.feitaEm ? `<div class="s">Concluída em ${ddmm(e.feitaEm)}</div>` : ''}</div></div>`).join('')}</div>
        <button class="btn sec wide" style="margin-top:10px" data-act="editCurso" data-id="${c.id}">Editar curso</button></div>` : ''}
    </section>`;
  }).join('');
}

/* ================= AJUSTES (sheet) ================= */
/* ---------- quem pode entrar (só o administrador vê) ---------- */
const souAdmin = () => !!(me && me.email && CFG.admin && me.email.toLowerCase() === CFG.admin.toLowerCase());
const refAcesso = () => fdb.doc('config/acesso');
async function carregarAcesso(){
  const box = $('#acessoLista'); if (!box) return;
  try {
    const s = await refAcesso().get(); const emails = (s.exists && Array.isArray(s.data().emails) ? s.data().emails : []).filter(e => typeof e === 'string');
    box.innerHTML = emails.length ? emails.map(e => `<div class="row"><span class="grow small" style="overflow-wrap:anywhere">${esc(e)}</span><button type="button" class="mini" data-act="acessoDel" data-v="${esc(e)}">Remover</button></div>`).join('') : '<span class="small muted">Ninguém além de você por enquanto.</span>';
  } catch(e) { box.innerHTML = `<span class="small muted">Não deu para carregar a lista: ${esc(e.message)}</span>`; }
}
let equipesCache = null;
async function carregarEquipes(){
  const box = $('#eqLista2'); if (!box) return;
  try {
    const qs = await fdb.collection('equipes').get(); equipesCache = qs.docs.map(d => ({id: d.id, corretores: (d.data().corretores || []).filter(e => typeof e === 'string')}));
    const nome = e => { const p = Object.values(people).find(x => x && x.email === e); return p && p.nome ? `${esc(p.nome)} <span class="muted">${esc(e)}</span>` : esc(e); };
    box.innerHTML = equipesCache.length ? equipesCache.map(d => `<div class="card" style="box-shadow:none;background:var(--surface);padding:12px"><div class="sec-row"><b class="small" style="overflow-wrap:anywhere">${nome(d.id)}</b><span style="display:flex;gap:6px"><button type="button" class="mini" data-act="eqEditar" data-v="${esc(d.id)}">Editar</button><button type="button" class="mini" data-act="eqRemover" data-v="${esc(d.id)}">Remover</button></span></div>
      <div class="small" style="margin-top:6px;display:grid;gap:2px">${d.corretores.map(e => `<span style="overflow-wrap:anywhere">· ${nome(e)}</span>`).join('')}</div></div>`).join('') : '<span class="small muted">Nenhum gerente ainda.</span>';
  } catch(e) { box.innerHTML = `<span class="small muted">Não deu para carregar: ${esc(e.message)}</span>`; }
  renderEqPicker();
}
// Escolha por toque: primeiro o gerente, depois os corretores dele, entre quem já entrou no Foco.
const eqSel = {ger: '', cors: new Set()};
function pessoasFoco(){
  const vistos = new Set();
  return Object.values(people).filter(p => p && p.email && !vistos.has(p.email) && vistos.add(p.email)).sort((a, b) => (a.nome || a.email).localeCompare(b.nome || b.email));
}
function linhaPessoa(p, act, on, extra){
  const av = p.foto ? `<img src="${esc(p.foto)}" alt="" referrerpolicy="no-referrer">` : esc(initials(p.nome || p.email));
  return `<button type="button" class="row rowbtn" data-act="${act}" data-v="${esc(p.email)}" aria-pressed="${on}" style="${on ? 'background:color-mix(in srgb, var(--accent) 14%, transparent);border-radius:12px' : ''}">
    <span class="avatar" style="width:32px;height:32px;font-size:12px">${av}</span><span class="grow" style="min-width:0"><span class="t" style="display:block">${esc(p.nome || p.email.split('@')[0])}</span><span class="s" style="overflow-wrap:anywhere">${esc(p.email)}${extra ? ' · ' + extra : ''}</span></span>
    <span style="width:22px;height:22px;border-radius:50%;flex:none;display:grid;place-items:center;${on ? 'background:var(--accent);color:#fff' : 'border:2px solid var(--line, #8e8e93)'}">${on ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>' : ''}</span></button>`;
}
function renderEqPicker(){
  const box = $('#eqPicker'); if (!box) return;
  const todos = pessoasFoco(), gerentes = new Set((equipesCache || []).map(d => d.id));
  const timeDe = e => (equipesCache || []).filter(d => d.corretores.includes(e) && d.id !== eqSel.ger).map(d => { const g = todos.find(p => p.email === d.id); return primeiroNome(g ? g.nome : d.id); });
  if (!todos.length) { box.innerHTML = '<span class="small muted">Ninguém entrou no Foco ainda.</span>'; return; }
  if (!eqSel.ger) {
    box.innerHTML = `<div class="small muted">1. Toque em quem vai ser o gerente</div><div class="list">${todos.map(p => linhaPessoa(p, 'eqPickGer', false, gerentes.has(p.email) ? 'já é gerente' : '')).join('')}</div>`;
    return;
  }
  const g = todos.find(p => p.email === eqSel.ger) || {email: eqSel.ger, nome: eqSel.ger};
  box.innerHTML = `<div class="sec-row"><div class="small">Gerente: <b>${esc(g.nome || g.email)}</b></div><button type="button" class="link small" data-act="eqPickGer" data-v="">Trocar</button></div>
    <div class="small muted">2. Toque nos corretores da equipe · ${eqSel.cors.size} ${eqSel.cors.size === 1 ? 'escolhido' : 'escolhidos'}</div>
    <div class="list">${todos.filter(p => p.email !== eqSel.ger).map(p => { const t = timeDe(p.email); return linhaPessoa(p, 'eqPickCor', eqSel.cors.has(p.email), t.length ? 'equipe de ' + esc(t.join(', ')) : ''); }).join('')}</div>
    <div style="display:flex;gap:8px"><button type="button" class="btn sec" data-act="eqPickGer" data-v="" style="flex:1">Cancelar</button><button type="button" class="btn pri" data-act="eqSalvar" style="flex:2"${eqSel.cors.size ? '' : ' disabled'}>Salvar equipe</button></div>`;
}
async function importarAlimentos(file){
  const txt = await file.text(); let d;
  try { d = JSON.parse(txt); } catch(e) { throw new Error('O arquivo não é um arquivo de alimentos do Foco.'); }
  if (!d || d.tipo !== 'foco-alimentos' || !Array.isArray(d.itens)) throw new Error('O arquivo não é um arquivo de alimentos do Foco.');
  const novos = d.itens.filter(x => x && x.nome && isFinite(+x.kcal)).map(x => ({nome: String(x.nome).slice(0, 140), k: Math.round(+x.kcal), p: +x.p || 0, c: +x.c || 0, g: +x.g || 0, pn: String(x.porcao || 'porção').slice(0, 40), pg: 100, sp: true, receita: true, fonte: String(d.fonte || '').slice(0, 120)}));
  if (!novos.length) throw new Error('Nenhum alimento válido no arquivo.');
  const chave = n => normNome(n);
  const mapa = new Map((S.alimentacao.meus || []).map(m => [chave(m.nome), m]));
  let add = 0, upd = 0; novos.forEach(n => { mapa.has(chave(n.nome)) ? upd++ : add++; mapa.set(chave(n.nome), n); });
  S.alimentacao.meus = [...mapa.values()]; save('alimentacao');
  return {add, upd, fonte: d.fonte};
}
function sheetAjustes(){
  if (souAdmin()) setTimeout(() => { carregarAcesso(); loadDirectory().then(carregarEquipes); }, 0);
  setTimeout(() => { blocoPush(); const f = $('#impArq'); if (f) f.addEventListener('change', async () => { const arq = f.files[0]; if (!arq) return;
    try { const r = await importarAlimentos(arq); toast(`${r.add} receitas importadas${r.upd ? `, ${r.upd} atualizadas` : ''}`); sheetAjustes(); } catch(e) { toast(e.message, true); } f.value = ''; }); }, 0);
  const th = (()=>{ try { return localStorage.getItem('foco-theme') || 'auto'; } catch(e) { return 'auto'; } })();
  openSheet('Ajustes', `<div class="form">
    <div class="card" style="display:flex;gap:12px;align-items:center;box-shadow:none;background:var(--surface)"><span class="avatar" style="width:48px;height:48px">${me.photoURL ? `<img src="${esc(me.photoURL)}" alt="" referrerpolicy="no-referrer">` : initials(me.displayName)}</span>
      <div class="grow" style="min-width:0"><b>${esc(me.displayName || '')}</b><div class="small muted" style="overflow-wrap:anywhere">${esc(me.email)}</div></div><button class="mini" data-act="sair">Sair</button></div>
    <div class="field"><label>Tema</label>${seg('tema', [['auto','Automático'],['light','Claro'],['dark','Escuro']], th)}</div>
    <div class="card" style="box-shadow:none;display:grid;gap:12px" id="cardNotif"><b>Notificações</b>
      <div class="switch"><div><b style="font-weight:500">Lembretes pela Google Agenda</b><div class="small muted">Retornos, visitas, compromissos e tarefas com horário entram na agenda já com aviso</div></div><button type="button" class="sw${lembreteAuto() ? ' on' : ''}" data-act="lembreteAuto" role="switch" aria-checked="${lembreteAuto()}"></button></div>
      <div class="field"><label>Avisar com antecedência de</label>${seg('antec', [['0','Na hora'],['15','15 min'],['30','30 min'],['60','1 h']], String(antec()))}</div>
      <div id="pushBox"><span class="small muted">Verificando notificações…</span></div>
    </div>
    <div class="field"><label>Frases do dia falam com você no</label>${seg('genero', [['m','Masculino'],['f','Feminino']], generoAtual() || '')}</div>
    <div class="card" style="box-shadow:none"><div class="sec-row"><div><b>Google Agenda</b><div class="small muted">${hasTok() ? 'Conectada nesta sessão' : 'Desconectada'}</div></div>${hasTok() ? '<span class="pill ok">Ativa</span>' : '<button class="mini" data-act="conectarAgenda">Conectar</button>'}</div></div>
    ${(() => { const inf = planInfo(), lig = planilhaLigada();
      const st = !lig ? 'Copia seus clientes para uma planilha só sua no Google Drive, atualizada sozinha a cada mudança.'
        : inf.erro ? 'Último erro: ' + inf.erro
        : inf.ultima ? 'Última cópia: ' + fmtPlanData(inf.ultima) + (planPendente ? ' · aguardando permissão da Google' : '')
        : 'Conectada. A primeira cópia sai na próxima mudança.';
      return `<div class="card" style="box-shadow:none;display:grid;gap:10px"><div class="sec-row"><div><b>Planilha de clientes</b><div class="small muted">${esc(st)}</div></div>${lig ? '<span class="pill ok">Ativa</span>' : '<button class="mini" data-act="conectarPlanilha">Conectar</button>'}</div>${lig ? `<div style="display:flex;gap:8px;flex-wrap:wrap"><a class="mini" href="https://docs.google.com/spreadsheets/d/${esc(S.prefs.planilhaId)}/edit" target="_blank" rel="noopener">Abrir planilha</a><button type="button" class="mini" data-act="copiarPlanilha">Copiar agora</button></div>` : ''}${lig && souAdmin() ? `<div class="switch"><div><b style="font-weight:500">Trazer de volta o que mudar na planilha</b><div class="small muted">${esc(leituraLigada() && inf.leitura ? 'Última alteração trazida: ' + fmtPlanData(inf.leitura) : 'Só nos seus clientes; não mexe em mais ninguém.')}</div></div><button type="button" class="sw${leituraLigada() ? ' on' : ''}" data-act="planilhaLer" role="switch" aria-checked="${leituraLigada()}"></button></div>` : ''}</div>`; })()}
    <div class="card" style="box-shadow:none"><div class="sec-row"><h2 style="margin:0">Produtos</h2><button class="mini" data-act="novoProduto">Adicionar</button></div><p class="small muted" style="margin:6px 0 0">${S.produtos.length} empreendimentos. Os da sua coordenação aparecem primeiro nas listas.</p><input class="inp" id="prodBusca" placeholder="Buscar empreendimento" style="margin-top:10px" autocomplete="off"><div class="list" id="prodLista" style="margin-top:8px">${[...S.produtos].sort((a, b) => (b.coord ? 1 : 0) - (a.coord ? 1 : 0) || a.nome.localeCompare(b.nome)).map(p => `<button class="row rowbtn" data-act="editProduto" data-id="${p.id}" data-busca="${esc(normNome(p.nome + (p.inc || '')))}"><i class="dot" style="background:${p.cor};width:12px;height:12px"></i><span class="grow"><span class="t" style="font-weight:500">${esc(p.nome)}</span><span class="s">${esc(p.inc || 'Sem incorporadora')}${p.coord ? ' · coordenação' : ''}</span></span><span class="small muted">${S.clientes.filter(c => c.produtoId === p.id).length || ''}</span>${ic('chev','s chev')}</button>`).join('')}</div></div>
    <div class="card" style="box-shadow:none"><div class="sec-row"><h2 style="margin:0">Corretores</h2><button class="mini" data-act="novoCorretor">Adicionar</button></div><div class="list" style="margin-top:8px">${S.corretores.map(c => `<button class="row rowbtn" data-act="editCorretor" data-id="${c.id}"><span class="avatar" style="width:28px;height:28px;font-size:11px">${esc(initials(c.nome))}</span><span class="grow t" style="font-weight:500">${esc(c.nome)}${c.id === 'eu' ? ' <span class="small muted">(você)</span>' : ''}</span><span class="small muted">${S.clientes.filter(x => x.corretorId === c.id).length}</span>${ic('chev','s chev')}</button>`).join('')}</div></div>
    ${souAdmin() ? `<div class="card" style="box-shadow:none;display:grid;gap:10px"><div><b>Quem pode entrar no Foco</b><div class="small muted">Só estes e-mails (e você) conseguem fazer login.</div></div>
      <div class="list" id="acessoLista"><span class="small muted">Carregando…</span></div>
      <div style="display:flex;gap:8px"><input class="inp" id="acessoEmail" type="email" inputmode="email" autocomplete="off" placeholder="email@gmail.com" style="flex:1;min-width:0"><button type="button" class="mini" data-act="acessoAdd">Liberar</button></div></div>
    <div class="card" style="box-shadow:none;display:grid;gap:10px"><div><b>Gerentes e equipes</b><div class="small muted">O gerente vê, sem poder alterar, todos os clientes dos corretores da equipe dele e recebe 0,5% do VGV que eles venderem.</div></div>
      <div id="eqLista2" style="display:grid;gap:8px"><span class="small muted">Carregando…</span></div>
      <div id="eqPicker" style="display:grid;gap:8px"><span class="small muted">Carregando pessoas…</span></div>
      <p class="small muted" style="margin:0">Aparecem aqui todos que já entraram no Foco. Para alguém novo aparecer, libere o e-mail em "Quem pode entrar" e peça para ele entrar uma vez.</p></div>` : ''}
    <button class="btn sec wide" data-act="metas">Metas de peso, macros e leitura</button>
    <div class="card" style="box-shadow:none;display:grid;gap:10px"><div class="sec-row"><b>Receitas e alimentos</b><span class="small muted num">${(S.alimentacao.meus || []).filter(m => m.receita).length} receitas · ${(S.alimentacao.meus || []).filter(m => !m.receita).length} cadastrados</span></div>
      <p class="small muted" style="margin:0">Importe um arquivo de receitas do Foco (.json). Elas ficam só na sua conta e aparecem na busca da refeição.</p>
      <label class="btn sec wide" for="impArq">${ic('plus','s')}Importar arquivo de receitas</label><input type="file" id="impArq" accept=".json,application/json" hidden>
      ${(S.alimentacao.meus || []).some(m => m.receita) ? `<button type="button" class="link small" data-act="askDel" style="justify-self:start;color:var(--err)">Remover receitas importadas</button>${confirmBox('Remover todas as receitas importadas? As refeições já registradas não mudam.', 'remReceitas', 'x')}` : ''}</div>
    <div class="sec-row"><span class="sync ${syncState}" id="syncInd"><i></i><span>${syncLabel()}</span></span><button class="link small" data-act="backup">Copiar backup</button></div>
  </div>`);
  const b = $('#prodBusca'); if (b) b.addEventListener('input', () => { const q = normNome(b.value); $('#prodLista').querySelectorAll('[data-busca]').forEach(r => r.hidden = q && !r.dataset.busca.includes(q)); });
}

/* ================= sheets ================= */
let sheetCb = null, sheetGen = 0, sheetNoHistorico = false;
function openSheet(title, html, onMount){
  sheetGen++;                                   // cada sheet aberta tem um número; fechamentos atrasados de outra não a afetam
  $('#sheetTitle').textContent = title; $('#sheetBody').innerHTML = html;
  const w = $('#sheetWrap'); w.hidden = false;
  // botão "voltar" do celular fecha a sheet em vez de sair do app
  if (!sheetNoHistorico) { try { history.pushState({focoSheet: sheetGen}, ''); sheetNoHistorico = true; } catch(e) {} }
  $('#sheetBody').querySelectorAll('.seg').forEach(placeThumb);
  requestAnimationFrame(() => requestAnimationFrame(() => w.classList.add('open')));
  sheetCb = onMount ? onMount($('#sheetBody')) : null;
  setTimeout(() => { const f = $('#sheetBody').querySelector('[autofocus]'); if (f) f.focus(); }, 380);
}
// closeSheet(gen): só fecha se a sheet aberta ainda for a de número "gen" (um salvamento lento não fecha a sheet nova).
function closeSheet(gen){
  const w = $('#sheetWrap'); if (w.hidden) return;
  if (typeof gen === 'number' && gen !== sheetGen) return;
  const minha = sheetGen; w.classList.remove('open');
  setTimeout(() => { if (sheetGen !== minha) return; w.hidden = true; $('#sheetBody').innerHTML = ''; }, RM.matches ? 0 : 420);
}
// Uma única entrada extra no histórico: o "voltar" consome ela fechando a sheet (ou, sem sheet aberta, só a descarta).
addEventListener('popstate', () => { if (!sheetNoHistorico) return; sheetNoHistorico = false; closeSheet(); });
addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
function prodOptions(cur, byName){
  const v = p => byName ? p.nome : p.id;
  const grp = {}; S.produtos.filter(p => !p.coord).forEach(p => { const k = p.inc || 'Outros'; (grp[k] = grp[k] || []).push(p); });
  const coord = S.produtos.filter(p => p.coord);
  const keys = Object.keys(grp).sort((a, b) => a === 'Outros' ? 1 : b === 'Outros' ? -1 : a.localeCompare(b));
  return (coord.length ? `<optgroup label="Minha coordenação">${coord.map(p => opt(v(p), p.nome, cur)).join('')}</optgroup>` : '')
    + keys.map(k => `<optgroup label="${esc(k)}">${grp[k].sort((a, b) => a.nome.localeCompare(b.nome)).map(p => opt(v(p), p.nome, cur)).join('')}</optgroup>`).join('');
}
const opt = (v, l, cur) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(l)}</option>`;
const val = id => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };
const num = id => { const v = parseFloat(val(id).replace(',', '.')); return isFinite(v) ? v : 0; };
const confirmBox = (msg, act, id) => `<div class="confirm" id="cfm" hidden><b>${msg}</b><div class="btnrow"><button type="button" class="btn sec" data-act="cfmNo">Manter</button><button type="button" class="btn dan" data-act="${act}" data-id="${id}">Excluir</button></div></div>`;

function blocoShare(c){
  if (c._recebido) { const dono = people[c._dono] || {};
    return `<div class="card share-info" style="box-shadow:none">${face(c._dono)}<div class="grow small"><b>Compartilhado por ${esc(dono.nome || dono.email || 'um parceiro')}</b><div class="muted">${c._soLeitura ? 'Você acompanha este cliente. Só quem compartilhou altera a ficha; fale com ele para atualizar.' : 'Suas alterações de etapa, retornos e anotações aparecem para ele também.'}</div></div></div>`; }
  const sh = c.shareId && sharesMeus[c.shareId], outros = sh ? sh.membros.filter(u => u !== me.uid) : [];
  return `<div class="card" style="box-shadow:none;display:grid;gap:10px">
    <div class="sec-row"><b>Compartilhar</b>${outros.length ? `<div class="faces">${outros.map(face).join('')}</div>` : ''}</div>
    <p class="small muted" style="margin:0">${outros.length ? 'Acompanham este cliente: ' + outros.map(u => esc((people[u] || {}).nome || (people[u] || {}).email || 'parceiro')).join(', ') + '.' : 'Escolha corretores que já entraram no Foco. O cliente aparece na conta deles e as atualizações valem para os dois lados.'}</p>
    <button type="button" class="btn sec wide" data-act="shareAbrir">${ic('users2','s')}${outros.length ? 'Alterar quem acompanha' : 'Compartilhar cliente'}</button>
    <div id="shBox" data-id="${c.id}" hidden style="display:grid;gap:10px"><div class="chips" id="shPeople" style="flex-wrap:wrap"><span class="small muted">Carregando…</span></div>
      <button type="button" class="btn pri wide" data-act="shareSalvar" data-id="${c.id}">Salvar compartilhamento</button></div>
  </div>`;
}
function sheetCliente(c){
  const novo = !c; const t = today();
  c = c || {nome:'', fone:'', produtoId: ui.clientesFiltroProd !== 'todos' ? ui.clientesFiltroProd : '', corretorId: !['todos','quentes'].includes(ui.clientesFiltroCor) ? ui.clientesFiltroCor : 'eu', etapa:'Novo lead', temp:'Quente', lembrete: t + 'T23:59', notas:'', contatos:[]};
  const idx = ETAPAS.indexOf(c.etapa);
  const fone = (c.fone || '').replace(/\D/g, ''), wa = fone ? 'https://wa.me/' + (fone.length <= 11 ? '55' + fone : fone) : '';
  openSheet(novo ? 'Novo cliente' : c.nome, `<form class="form" data-form="cliente" data-id="${c.id || ''}">
    ${!novo ? `<div class="btnrow">${wa ? `<a class="btn sec" href="${wa}" target="_blank" rel="noopener">${ic('chat','s')}WhatsApp</a>` : ''}<button type="button" class="btn pri" data-act="contato" data-id="${c.id}">${ic('check','s')}Retorno feito</button></div>
      ${idx >= 0 && idx < VI ? `<button type="button" class="btn sec wide" data-act="avancar" data-id="${c.id}">Avançar para ${ETAPAS[idx + 1]} ${ic('chev','s')}</button>` : ''}` : ''}
    <div class="field"><label for="cNome">Nome</label><input class="inp" id="cNome" value="${esc(c.nome)}" required ${novo ? 'autofocus' : ''} autocomplete="off"></div>
    <div class="field"><label for="cFone">Telefone / WhatsApp</label><input class="inp" id="cFone" type="tel" inputmode="tel" value="${esc(c.fone)}" placeholder="11 9 9999-9999"></div>
    <div class="f2"><div class="field"><label for="cProd">Produto</label><select class="inp" id="cProd">${prodOptions(c.produtoId)}<option value=""${!c.produtoId ? ' selected' : ''}>Outro / sem produto</option></select></div>
      <div class="field"><label for="cCor">Corretor</label><input class="inp" id="cCor" list="corList" value="${esc(c._recebido ? (c.corretorNome || '') : S.corretores.some(b => b.id === c.corretorId) ? B(c.corretorId).nome : '')}" placeholder="Nome do corretor" autocomplete="off"><datalist id="corList">${S.corretores.map(b => `<option value="${esc(b.nome)}"></option>`).join('')}</datalist></div></div>
    <div class="field"><label for="cGer">Gerente</label><input class="inp" id="cGer" list="gerList" value="${esc(c.gerente || '')}" placeholder="Nome do gerente (pode ser você)" autocomplete="off"><datalist id="gerList">${[...new Set([primeiroNome(me && me.displayName), ...S.clientes.map(x => x.gerente).filter(Boolean)])].filter(Boolean).map(n => `<option value="${esc(n)}"></option>`).join('')}</datalist></div>
    <div class="f2"><div class="field"><label for="cEtapa">Etapa do funil</label><select class="inp" id="cEtapa">${ETAPAS.map(e => opt(e, e, c.etapa)).join('')}</select></div>
      <div class="field"><label for="cTemp">Temperatura</label><select class="inp" id="cTemp">${TEMPS.map(e => opt(e, e, c.temp)).join('')}</select></div></div>
    <div class="field" id="cVendaBox" ${c.etapa === 'Venda' ? '' : 'hidden'}><label for="cVenda">Data da venda</label><input class="inp" id="cVenda" type="date" value="${esc(c.etapa === 'Venda' ? (c.vendaEm || dataVenda(c) || today()) : today())}" max="${today()}">
      <label for="cUnid" style="margin-top:6px">Unidade vendida</label><input class="inp" id="cUnid" value="${esc(c.unidade || '')}" placeholder="Ex.: Torre 2, apto 154 · Casa 37 · Lote 12, quadra B" autocomplete="off">
      <div class="switch" style="margin-top:8px"><div><b>Venda dividida com outra imobiliária</b><div class="small muted">A comissão é calculada só sobre a nossa parte</div></div><button type="button" class="sw${c.parceria ? ' on' : ''}" id="cDiv" data-act="sw" role="switch" aria-checked="${!!c.parceria}"></button></div>
      <div class="f2" id="cDivBox" ${c.parceria ? '' : 'hidden'}><div class="field"><label for="cDivNome">Imobiliária parceira</label><input class="inp" id="cDivNome" value="${esc(c.parceria || '')}" placeholder="Nome da imobiliária" autocomplete="off"></div>
        <div class="field"><label for="cDivPct">Nossa parte (%)</label><input class="inp num" id="cDivPct" inputmode="decimal" value="${pctBR(c.parceriaPct || 50)}" placeholder="50" autocomplete="off"></div></div></div>
    <div class="field"><label for="cValor">Valor do negócio (R$)</label><input class="inp num" id="cValor" inputmode="decimal" value="${c.valor ? fmt(c.valor) : ''}" placeholder="Ex.: 350.000" autocomplete="off"></div>
    <div class="field"><label for="cLem">Lembrete de retorno</label><input class="inp" id="cLem" type="datetime-local" value="${esc(c.lembrete || '')}"></div>
    <div class="switch"><div><b>Lembrete na Google Agenda</b><div class="small muted">Cria um evento de 15 min no horário do retorno</div></div>${(on => `<button type="button" class="sw${on ? ' on' : ''}" id="cCal" data-act="sw" role="switch" aria-checked="${on}"></button>`)(c.id ? !!c.calEventId : lembreteAuto())}</div>
    ${blocoVisita(c, novo)}
    <div class="field"><label for="cNotas">Anotações</label><textarea class="inp" id="cNotas" placeholder="Renda, FGTS, preferência de planta, objeções…">${esc(c.notas)}</textarea></div>
    <button class="btn pri wide" id="cSave">${novo ? 'Salvar cliente' : 'Salvar alterações'}</button>
    ${!novo && (c.contatos||[]).length ? `<div class="card" style="box-shadow:none"><h2>Retornos registrados</h2><div class="list">${[...c.contatos].reverse().slice(0, 8).map(x => `<div class="row small"><span class="grow">${parseDT(x).toLocaleString('pt-BR', {day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit'})}</span></div>`).join('')}</div></div>` : ''}
    ${!novo ? blocoShare(c) : ''}
    ${!novo ? (c._recebido ? `<button type="button" class="btn dan wide" data-act="askDel">Parar de acompanhar</button>${confirmBox('Parar de acompanhar ' + esc(c.nome) + '? O cliente continua com quem compartilhou.', 'delCliente', c.id)}`
      : `<button type="button" class="btn dan wide" data-act="askDel">${ic('trash','s')}Excluir cliente</button>${confirmBox('Excluir ' + esc(c.nome) + '? Isso não pode ser desfeito' + (c.shareId ? ' e some também para quem você compartilhou' : '') + '.', 'delCliente', c.id)}`) : ''}
  </form>`);
  if (c._soLeitura) { const f = $('#sheetBody form'); f.querySelectorAll('input,select,textarea').forEach(x => x.disabled = true);
    f.querySelectorAll('[data-act=contato],[data-act=avancar],[data-act=visitaToggle],[data-act=visitaFeita],#cSave,#cCal').forEach(x => x.closest('.switch') ? x.closest('.switch').remove() : x.remove()); }
}
const TIPOS_VISITA = ['Visita ao decorado','Visita ao escritório','Visita ao imóvel','Visita ao stand','Visita à obra'];
const visitasDe = c => c && c.id ? atend.filter(a => a.clienteId === c.id && a.status !== 'cancelado').sort(byKey('inicio')) : [];
function blocoVisita(c, novo){
  const vs = visitasDe(c), now = localDT(new Date());
  const prox = vs.filter(a => a.status !== 'realizado');
  const feitas = vs.filter(a => a.status === 'realizado');
  const t = today(), am = addDays(t, 1), p = P(c.produtoId);
  return `<div class="card" style="box-shadow:none;display:grid;gap:12px">
    <div class="sec-row"><b>Visita</b>${feitas.length ? `<span class="pill ok">${feitas.length} ${feitas.length === 1 ? 'efetuada' : 'efetuadas'}</span>` : ''}</div>
    ${prox.map(a => `<div class="row" style="padding:0;border:0">${ic('agenda','s')}<div class="grow"><div class="t" style="font-weight:600">${esc(a.titulo)}</div><div class="s">${parseD(a.inicio).toLocaleDateString('pt-BR', {weekday:'short', day:'2-digit', month:'short'})}, ${a.inicio.slice(11,16)}${a.local ? ' · ' + esc(a.local) : ''}${a.inicio < now ? ' · <span class="down">já passou</span>' : ''}</div></div>
      <button type="button" class="mini" data-act="visitaFeita" data-id="${a.id}" data-c="${c.id}">Efetuada</button></div>`).join('')}
    <div id="vForm" hidden>
      <div class="form">
        <div class="field"><label for="vTipo">Tipo</label><select class="inp" id="vTipo">${TIPOS_VISITA.map(x => opt(x, x, 'Visita ao decorado')).join('')}</select></div>
        <div class="field"><label for="vDia">Dia</label><input class="inp" id="vDia" type="date" value="${am}" min="${t}"></div>
        <div class="f2"><div class="field"><label for="vHora">Hora</label><input class="inp" id="vHora" type="time" value="10:00"></div>
          <div class="field"><label for="vDur">Duração</label><select class="inp" id="vDur">${[[30,'30 min'],[60,'1 h'],[90,'1h30'],[120,'2 h']].map(([v,l]) => opt(String(v), l, '60')).join('')}</select></div></div>
        <div class="field"><label for="vLocal">Local</label><input class="inp" id="vLocal" value="${c.produtoId && p.nome !== 'Sem produto' ? esc('Stand ' + p.nome) : ''}" placeholder="Stand, decorado, endereço…"></div>
        <div class="field"><label>Com parceiros (opcional)</label><div class="chips" id="vPeople" style="flex-wrap:wrap"><span class="small muted">Carregando…</span></div></div>
        <div class="switch"><div><b>Google Agenda e convites</b><div class="small muted">Cria o evento e convida os parceiros</div></div><button type="button" class="sw on" id="vCal" data-act="sw" role="switch" aria-checked="true"></button></div>
        <p class="small muted" style="margin:0">A visita é agendada ao salvar o cliente e a etapa passa para "Visita agendada".</p>
      </div>
    </div>
    <button type="button" class="btn sec wide" data-act="visitaToggle" id="vBtn">${ic('plus','s')}${prox.length ? 'Agendar outra visita' : 'Agendar visita'}</button>
  </div>`;
}
function sheetVenda(c){
  openSheet('Registrar venda', `<div class="form">
    <div class="card" style="box-shadow:none"><b>${esc(c.nome)}</b><div class="small muted">${esc(P(c.produtoId).nome)}</div></div>
    <div class="field"><label for="vdUnid">Unidade vendida</label><input class="inp" id="vdUnid" value="${esc(c.unidade || '')}" placeholder="Ex.: Torre 2, apto 154" autocomplete="off" autofocus></div>
    <div class="f2"><div class="field"><label for="vdData">Data da venda</label><input class="inp" id="vdData" type="date" value="${today()}" max="${today()}"></div>
      <div class="field"><label for="vdValor">Valor (R$)</label><input class="inp num" id="vdValor" inputmode="decimal" value="${c.valor ? fmt(c.valor) : ''}" placeholder="350.000"></div></div>
    <button type="button" class="btn pri wide" data-act="vendaConfirmar" data-id="${c.id}">${ic('check','s')}Registrar venda</button>
  </div>`);
}
async function saveCliente(form){
  const id = form.dataset.id, novo = !id;
  // validações primeiro: se algo falta, nada é alterado nem duplicado
  if (!val('cNome')) return toast('Digite o nome do cliente.', true);
  if (val('cEtapa') === 'Venda' && !val('cUnid')) { const u = $('#cUnid'); if (u) { u.focus(); u.scrollIntoView({block: 'center', behavior: RM.matches ? 'auto' : 'smooth'}); } return toast('Qual foi a unidade vendida? Preencha para registrar a venda.', true); }
  const vf0 = $('#vForm');
  if (vf0 && !vf0.hidden && (!val('vDia') || !val('vHora'))) return toast('Escolha o dia e a hora da visita.', true);
  const gen = sheetGen;
  const c = novo ? {id: uid(), criado: new Date().toISOString(), contatos: []} : findCli(id);
  const etapaAnt = c.etapa;
  const corNome = val('cCor');
  let cor = {id: c.corretorId};
  if (c._recebido) c.corretorNome = corNome;
  else { cor = corNome ? S.corretores.find(b => normNome(b.nome) === normNome(corNome)) : S.corretores.find(b => b.id === 'eu');
    if (!cor) { cor = {id: uid(), nome: corNome}; S.corretores.push(cor); save('corretores'); } }
  const divOn = val('cEtapa') === 'Venda' && $('#cDiv') && $('#cDiv').classList.contains('on'), divNome = val('cDivNome'), divPct = parseFloat(String(val('cDivPct')).replace('%', '').replace(',', '.'));
  if (divOn && !divNome) { const d = $('#cDivNome'); if (d) d.focus(); return toast('Com qual imobiliária a venda foi dividida?', true); }
  if (divOn && !(divPct > 0 && divPct < 100)) { const d = $('#cDivPct'); if (d) d.focus(); return toast('Nossa parte: digite um percentual entre 1 e 99.', true); }
  if (val('cGer')) c.gerente = val('cGer'); else delete c.gerente;
  Object.assign(c, {nome: val('cNome'), fone: val('cFone'), produtoId: val('cProd'), corretorId: cor.id, temp: val('cTemp'), lembrete: val('cLem'), notas: val('cNotas'), valor: parseBRL(val('cValor'))});
  if (etapaAnt) mudarEtapa(c, val('cEtapa')); else c.etapa = val('cEtapa');
  marcarVenda(c); if (c.etapa === 'Venda' && val('cVenda')) c.vendaEm = val('cVenda');
  if (c.etapa === 'Venda') c.unidade = val('cUnid');
  if (c.etapa === 'Venda' && divOn) { c.parceria = divNome; c.parceriaPct = divPct; } else { delete c.parceria; delete c.parceriaPct; }
  if (novo) S.clientes.push(c);
  const wantCal = $('#cCal').classList.contains('on');
  const vf = $('#vForm'), querVisita = vf && !vf.hidden;
  let visita = null;
  if (querVisita) {
    const parts = [me.uid, ...[...document.querySelectorAll('#vPeople .chip.on')].map(b => b.dataset.v)];
    visita = {titulo: val('vTipo'), cliente: c.nome, clienteId: c.id, produto: P(c.produtoId).nome !== 'Sem produto' ? P(c.produtoId).nome : '', inicio: val('vDia') + 'T' + val('vHora'), duracao: +val('vDur') || 60,
      local: val('vLocal'), notas: [c.fone && 'Telefone do cliente: ' + c.fone, c.notas].filter(Boolean).join('\n'), participantes: [...new Set(parts)], emailsExtras: '', convite: $('#vCal').classList.contains('on'), criadoPor: me.uid, status: 'ativo', atualizado: Date.now()};
  }
  const btn = $('#cSave'); btn.disabled = true; btn.innerHTML = '<span class="spin"></span>Salvando';
  if ((wantCal || (visita && visita.convite)) && !hasTok()) { try { await requestTok(); } catch(e) {} }
  // Sem token, não tenta de novo fora do toque (o navegador bloqueia o popup): avisa que o lembrete não foi.
  let avisoAgenda = '';
  if (wantCal && !hasTok() && c.lembrete && ATIVAS.includes(c.etapa)) avisoAgenda = 'o lembrete não foi para a Google Agenda (agenda não conectada)';
  else { try { await syncClienteCal(c, wantCal); } catch(e) { avisoAgenda = 'o lembrete não foi para a Google Agenda: ' + e.message; } }
  salvarCli(c);
  const fechar = () => { closeSheet(gen); render(false); };
  if (visita) {
    if (visita.convite && !hasTok()) visita.convite = false;
    try { await gravarAtend(visita, null, []); delete gcache[visita.inicio.slice(0,10)];
      if (ETAPAS.indexOf(c.etapa) < ETAPAS.indexOf('Visita agendada')) { mudarEtapa(c, 'Visita agendada'); salvarCli(c); }
      fechar();
      toast(`Visita de ${c.nome} agendada para ${ddmm(visita.inicio)} às ${visita.inicio.slice(11,16)}` + (avisoAgenda ? ', mas ' + avisoAgenda : ''), !!avisoAgenda); return; }
    catch(e) { fechar(); toast('Cliente salvo, mas a visita não foi agendada: ' + e.message, true); return; }
  }
  fechar();
  if (avisoAgenda) toast((novo ? 'Cliente adicionado' : 'Cliente atualizado') + ', mas ' + avisoAgenda, true);
  else toast(novo ? 'Cliente adicionado' : 'Cliente atualizado');
}
async function syncClienteCal(c, want){
  if (want && c.lembrete && ATIVAS.includes(c.etapa)) {
    const body = {summary: `Retorno: ${comCorretor(c.nome, corretorDoCliente(c))}`, description: `${P(c.produtoId).nome} · ${c.etapa} · corretor: ${B(c.corretorId).nome}${c.fone ? '\nTelefone: ' + c.fone : ''}${c.notas ? '\n\n' + c.notas : ''}`, start: evTime(c.lembrete), end: evTime(endOf(c.lembrete, 15)), reminders: {useDefault: false, overrides: [{method: 'popup', minutes: antec()}]}};
    if (c.calEventId) { try { await cal('calendars/primary/events/' + c.calEventId, {method: 'PATCH', body: JSON.stringify(body)}); return; } catch(e) { c.calEventId = null; } }
    const ev = await cal('calendars/primary/events', {method: 'POST', body: JSON.stringify(body)}); c.calEventId = ev.id;
  } else if (c.calEventId) {
    try { await cal('calendars/primary/events/' + c.calEventId, {method: 'DELETE'}); } catch(e) {}
    c.calEventId = null;
  }
}

async function sheetAtend(a){
  const novo = !a, t = ui.tab === 'agenda' ? ui.agendaDia : today();
  const mine = !a || a.criadoPor === me.uid;
  if (!novo && !mine) return sheetAtendView(a);
  a = a || {titulo:'Atendimento', cliente:'', produto:'', inicio: t + 'T10:00', duracao: 60, local:'', participantes:[me.uid], emailsExtras:'', notas:'', convite:true};
  openSheet(novo ? 'Novo atendimento' : 'Editar atendimento', `<form class="form" data-form="atend" data-id="${a.id || ''}">
    <div class="field"><label for="aTit">Tipo</label><select class="inp" id="aTit">${['Atendimento','Visita ao escritório','Visita ao decorado','Visita ao imóvel','Visita ao stand','Visita à obra','Assinatura','Reunião','Plantão'].map(x => opt(x, x, a.titulo)).join('')}</select></div>
    <div class="field"><label for="aCli">Cliente</label><input class="inp" id="aCli" list="cliList" value="${esc(a.cliente)}" placeholder="Nome do cliente" autocomplete="off"><datalist id="cliList">${ativos().map(c => `<option value="${esc(c.nome)}"></option>`).join('')}</datalist></div>
    <div class="field"><label for="aProd">Produto</label><select class="inp" id="aProd"><option value="">—</option>${prodOptions(a.produto, true)}</select></div>
    <div class="f3"><div class="field"><label for="aDia">Dia</label><input class="inp" id="aDia" type="date" value="${a.inicio.slice(0,10)}" required></div>
      <div class="field"><label for="aHora">Hora</label><input class="inp" id="aHora" type="time" value="${a.inicio.slice(11,16)}" required></div>
      <div class="field"><label for="aDur">Duração</label><select class="inp" id="aDur">${[[30,'30 min'],[60,'1 h'],[90,'1h30'],[120,'2 h'],[180,'3 h']].map(([v,l]) => opt(String(v), l, String(a.duracao))).join('')}</select></div></div>
    <div class="field"><label for="aLocal">Local</label><input class="inp" id="aLocal" value="${esc(a.local)}" placeholder="Stand, imobiliária, endereço…"></div>
    <div class="field"><label>Parceiros no app</label><div class="chips" id="aPeople" style="flex-wrap:wrap"><span class="small muted">Carregando…</span></div></div>
    <div class="field"><label for="aEmails">Outros e-mails (separe por vírgula)</label><input class="inp" id="aEmails" type="email" multiple value="${esc(a.emailsExtras || '')}" placeholder="cliente@gmail.com"></div>
    <div class="field"><label for="aNotas">Observações</label><textarea class="inp" id="aNotas">${esc(a.notas || '')}</textarea></div>
    <div class="switch"><div><b>Criar na Google Agenda e enviar convites</b><div class="small muted">Os participantes recebem o convite por e-mail</div></div><button type="button" class="sw${a.convite !== false ? ' on' : ''}" id="aCal" data-act="sw" role="switch" aria-checked="${a.convite !== false}"></button></div>
    <button class="btn pri wide" id="aSave">${novo ? 'Agendar' : 'Salvar alterações'}</button>
    ${!novo ? `<button type="button" class="btn dan wide" data-act="askDel">Cancelar atendimento</button><div class="confirm" id="cfm" hidden><b>Cancelar este atendimento? Os participantes serão avisados pela agenda.</b><div class="btnrow"><button type="button" class="btn sec" data-act="cfmNo">Manter</button><button type="button" class="btn dan" data-act="delAtend" data-id="${a.id}">Cancelar</button></div></div>` : ''}
  </form>`);
  await loadDirectory();
  const sel = new Set(a.participantes || [me.uid]); sel.add(me.uid);
  const box = $('#aPeople'); if (!box) return;
  const others = Object.entries(people).filter(([u]) => u !== me.uid);
  box.innerHTML = others.length ? others.map(([u, p]) => `<button type="button" class="chip${sel.has(u) ? ' on' : ''}" data-act="pickPerson" data-v="${u}">${esc(p.nome || p.email)}</button>`).join('')
    : '<span class="small muted">Ninguém mais entrou no app ainda. Quando um parceiro fizer login com o Google, ele aparece aqui. Até lá, use "Outros e-mails".</span>';
}
function sheetAtendView(a){
  const dono = people[a.criadoPor] || {};
  openSheet(a.titulo, `<div class="form">
    <div class="card" style="box-shadow:none;display:grid;gap:8px">
      <div style="font-size:20px;font-weight:700">${esc(a.titulo)}${a.cliente ? ' · ' + esc(a.cliente) : ''}</div>
      <div class="small">${ic('clock','s')} ${parseD(a.inicio).toLocaleDateString('pt-BR', {weekday:'long', day:'numeric', month:'long'})}, ${a.inicio.slice(11,16)}–${endOf(a.inicio, a.duracao || 60).slice(11,16)}</div>
      ${a.local ? `<div class="small">${ic('pin','s')} ${esc(a.local)}</div>` : ''}${a.produto ? `<div class="small muted">${esc(a.produto)}</div>` : ''}
      ${a.notas ? `<p class="small" style="margin:4px 0 0;white-space:pre-wrap">${esc(a.notas)}</p>` : ''}
    </div>
    <div class="card" style="box-shadow:none"><h2>Participantes</h2><div class="list">${(a.participantes||[]).map(u => `<div class="row">${face(u)}<span class="grow">${esc((people[u]||{}).nome || (people[u]||{}).email || 'Participante')}${u === a.criadoPor ? ' <span class="small muted">organizador</span>' : ''}</span></div>`).join('')}</div></div>
    ${a.htmlLink && a.criadoPor === me.uid ? `<a class="btn sec wide" href="${esc(a.htmlLink)}" target="_blank" rel="noopener">${ic('link','s')}Abrir no Google Agenda</a>` : ''}
    <p class="small muted" style="margin:0">Só ${esc(dono.nome || 'o organizador')} pode alterar este atendimento. O convite chega no seu e-mail e na sua Google Agenda.</p>
    <button class="btn dan wide" data-act="sairAtend" data-id="${a.id}">Sair deste atendimento</button>
  </div>`);
}
async function saveAtend(form){
  const id = form.dataset.id, novo = !id;
  const old = novo ? null : atend.find(x => x.id === id);
  const parts = [...document.querySelectorAll('#aPeople .chip.on')].map(b => b.dataset.v);
  if (!parts.includes(me.uid)) parts.unshift(me.uid);
  const extras = val('aEmails').split(/[,;\s]+/).filter(x => /.+@.+\..+/.test(x));
  const data = {titulo: val('aTit'), cliente: val('aCli'), produto: val('aProd'), inicio: val('aDia') + 'T' + val('aHora'), duracao: +val('aDur') || 60, local: val('aLocal'), notas: val('aNotas'),
    participantes: parts, emailsExtras: extras.join(', '), convite: $('#aCal').classList.contains('on'), criadoPor: old ? old.criadoPor : me.uid, status: 'ativo', atualizado: Date.now()};
  if (!val('aDia') || !val('aHora')) return toast('Escolha o dia e a hora.', true);
  const btn = $('#aSave'); btn.disabled = true; btn.innerHTML = '<span class="spin"></span>Agendando';
  try {
    if (data.convite && !hasTok()) await requestTok(); // abre a permissão ainda dentro do toque
    await gravarAtend(data, old, extras);
    ui.agendaDia = data.inicio.slice(0,10); delete gcache[ui.agendaDia];
    closeSheet(); toast(novo ? (data.convite ? 'Atendimento agendado e convites enviados' : 'Atendimento agendado') : 'Atendimento atualizado');
    if (ui.tab !== 'agenda') { switchTab('agenda'); } else render(false);
  } catch(e) { btn.disabled = false; btn.textContent = novo ? 'Agendar' : 'Salvar alterações'; toast('Não deu para agendar: ' + e.message, true); }
}
// Corretor do cliente do atendimento (pelo vínculo ou, se não houver, pelo nome do cliente)
function corretorDoCliente(c){ const n = !c ? '' : c._recebido ? (c.corretorNome || '') : B(c.corretorId || 'eu').nome || ''; return n === '—' ? '' : n; }
function corretorDoAtend(data){
  const nome = typeof data.cliente === 'string' ? data.cliente : '';
  const c = (data.clienteId && findCli(data.clienteId)) || (nome && CLI().find(x => normNome(x.nome) === normNome(nome)));
  return corretorDoCliente(c);
}
const comCorretor = (cliente, cor) => cliente + (cor ? ` (corretor: ${cor})` : '');
// grava no Google Agenda (com convites) e no Firestore; usado pela agenda e pelo cadastro do cliente
async function gravarAtend(data, old, extras){
  const parts = data.participantes;
  {
    if (data.convite) {
      await loadPeople(parts);
      const emails = [...new Set(parts.filter(u => u !== me.uid).map(u => (people[u]||{}).email).filter(Boolean).concat(extras))];
      const cor = data.cliente ? corretorDoAtend(data) : '';
      const body = {summary: data.titulo + (data.cliente ? ' · ' + comCorretor(data.cliente, cor) : ''), location: data.local,
        description: [data.produto && 'Produto: ' + data.produto, data.notas].filter(Boolean).join('\n\n') + '\n\nAgendado pelo Foco.',
        start: evTime(data.inicio), end: evTime(endOf(data.inicio, data.duracao)), attendees: emails.map(email => ({email})), reminders: {useDefault: false, overrides: [{method: 'popup', minutes: Math.max(antec(), 30)}, {method: 'popup', minutes: 24 * 60}]}};
      let ev;
      if (old && old.eventId) ev = await cal(`calendars/primary/events/${old.eventId}?sendUpdates=all`, {method: 'PATCH', body: JSON.stringify(body)});
      else ev = await cal('calendars/primary/events?sendUpdates=all', {method: 'POST', body: JSON.stringify(body)});
      Object.assign(data, {eventId: ev.id, iCalUID: ev.iCalUID, htmlLink: ev.htmlLink});
    } else if (old && old.eventId) {
      try { await cal(`calendars/primary/events/${old.eventId}?sendUpdates=all`, {method: 'DELETE'}); } catch(e) {}
      Object.assign(data, {eventId: null, iCalUID: null, htmlLink: null});
    }
    try {
      if (!old) { data.criado = Date.now(); await fdb.collection('atendimentos').add(data); }
      else await fdb.doc('atendimentos/' + old.id).update(data);
    } catch(e) {
      // o evento acabou de ser criado agora e o Foco não gravou: apaga para não sobrar convite órfão nem duplicar na nova tentativa
      if (data.convite && data.eventId && !(old && old.eventId)) { try { await cal(`calendars/primary/events/${data.eventId}?sendUpdates=all`, {method: 'DELETE'}); } catch(_) {} }
      throw e;
    }
  }
}

function sheetNovoAgenda(){
  const op = (act, icn, t, d) => `<button type="button" class="row rowbtn opcao" data-act="${act}"><span class="op-ic">${ic(icn)}</span><span class="grow"><span class="t" style="display:block">${t}</span><span class="s">${d}</span></span>${ic('chev','s chev')}</button>`;
  openSheet('Adicionar na agenda', `<div class="list">
    ${op('novoAtend', 'users2', 'Visita ou atendimento', 'Com cliente, produto e parceiros. Envia convite pela Google Agenda.')}
    ${op('novoCompromisso', 'clock', 'Compromisso', 'Reunião, médico, treinamento: com horário, sem cliente.')}
    ${op('novaTarefa', 'check', 'Tarefa', 'Algo para fazer no dia, com ou sem horário. Você marca quando concluir.')}
  </div>`);
}
function sheetTarefa(x, tipo){
  const novo = !x; tipo = x ? x.tipo : tipo;
  const comp = tipo === 'compromisso', dia = ui.tab === 'agenda' ? ui.agendaDia : today();
  x = x || {tipo, titulo:'', data: dia, hora: comp ? '09:00' : '', duracao: 60, local:'', categoria: 'Trabalho', prioridade:'normal', notas:'', repetir:'', cal: lembreteAuto()};
  openSheet(novo ? (comp ? 'Novo compromisso' : 'Nova tarefa') : (comp ? 'Compromisso' : 'Tarefa'), `<form class="form" data-form="tarefa" data-id="${x.id || ''}" data-tipo="${tipo}">
    <div class="field"><label for="tTit">${comp ? 'O que é' : 'O que fazer'}</label><input class="inp" id="tTit" value="${esc(x.titulo)}" required ${novo ? 'autofocus' : ''} autocomplete="off" placeholder="${comp ? 'Reunião de equipe, dentista, treinamento…' : 'Enviar tabela para a equipe, pagar boleto…'}"></div>
    <div class="f2"><div class="field"><label for="tDia">Dia</label><input class="inp" id="tDia" type="date" value="${x.data}" required></div>
      <div class="field"><label for="tHora">Hora${comp ? '' : ' (opcional)'}</label><input class="inp" id="tHora" type="time" value="${x.hora || ''}" ${comp ? 'required' : ''}></div></div>
    ${comp ? `<div class="f2"><div class="field"><label for="tDur">Duração</label><select class="inp" id="tDur">${[[30,'30 min'],[60,'1 h'],[90,'1h30'],[120,'2 h'],[180,'3 h'],[240,'4 h']].map(([v,l]) => opt(String(v), l, String(x.duracao || 60))).join('')}</select></div>
      <div class="field"><label for="tLocal">Local</label><input class="inp" id="tLocal" value="${esc(x.local || '')}" placeholder="Opcional"></div></div>` : ''}
    <div class="f2"><div class="field"><label for="tCat">Categoria</label><select class="inp" id="tCat">${CATS_TAREFA.map(c => opt(c, c, x.categoria)).join('')}</select></div>
      ${comp ? `<div class="field"><label for="tRep">Repetir</label><select class="inp" id="tRep">${[['','Não repetir'],['7','Toda semana'],['14','A cada 2 semanas'],['30','Todo mês']].map(([v,l]) => opt(v, l, x.repetir || '')).join('')}</select></div>`
        : `<div class="field"><label for="tPri">Prioridade</label><select class="inp" id="tPri">${[['normal','Normal'],['alta','Alta']].map(([v,l]) => opt(v, l, x.prioridade)).join('')}</select></div>`}</div>
    ${!comp && novo ? `<div class="field"><label for="tRep">Repetir</label><select class="inp" id="tRep">${[['','Não repetir'],['1','Todo dia'],['7','Toda semana'],['30','Todo mês']].map(([v,l]) => opt(v, l, '')).join('')}</select></div>` : ''}
    <div class="field"><label for="tNotas">Observações</label><textarea class="inp" id="tNotas" rows="3">${esc(x.notas || '')}</textarea></div>
    <div class="switch"><div><b>Colocar na Google Agenda</b><div class="small muted">${comp ? 'Cria o evento com lembrete' : 'Só para tarefas com horário'}</div></div><button type="button" class="sw${x.cal || x.calEventId ? ' on' : ''}" id="tCal" data-act="sw" role="switch" aria-checked="${!!(x.cal || x.calEventId)}"></button></div>
    <button class="btn pri wide" id="tSave">${novo ? 'Salvar' : 'Salvar alterações'}</button>
    ${!novo && !comp ? `<button type="button" class="btn sec wide" data-act="tarefaOk" data-id="${x.id}">${x.feitaEm ? 'Marcar como não feita' : ic('check','s') + 'Concluir tarefa'}</button>` : ''}
    ${!novo ? `<button type="button" class="btn dan wide" data-act="askDel">Excluir</button>${confirmBox('Excluir ' + (comp ? 'este compromisso' : 'esta tarefa') + '?', 'delTarefa', x.id)}` : ''}
  </form>`);
}
async function syncTarefaCal(x, want){
  const comHora = !!x.hora;
  if (want && comHora) {
    const ini = x.data + 'T' + x.hora, dur = x.tipo === 'compromisso' ? (x.duracao || 60) : 30;
    const body = {summary: (x.tipo === 'tarefa' ? 'Tarefa: ' : '') + x.titulo, location: x.local || '', description: [x.categoria, x.notas].filter(Boolean).join('\n') + '\n\nCriado pelo Foco.',
      start: evTime(ini), end: evTime(endOf(ini, dur)), reminders: {useDefault: false, overrides: [{method: 'popup', minutes: antec()}]}};
    if (x.calEventId) { try { await cal('calendars/primary/events/' + x.calEventId, {method: 'PATCH', body: JSON.stringify(body)}); return; } catch(e) { x.calEventId = null; } }
    const ev = await cal('calendars/primary/events', {method: 'POST', body: JSON.stringify(body)}); x.calEventId = ev.id;
  } else if (x.calEventId) { try { await cal('calendars/primary/events/' + x.calEventId, {method: 'DELETE'}); } catch(e) {} x.calEventId = null; }
}
async function saveTarefa(form){
  const id = form.dataset.id, tipo = form.dataset.tipo, novo = !id;
  if (!val('tTit')) return toast('Digite um título.', true);
  const gen = sheetGen;
  const x = novo ? {id: uid(), tipo, criado: today()} : find(S.tarefas, id);
  Object.assign(x, {titulo: val('tTit'), data: val('tDia'), hora: val('tHora'), categoria: val('tCat'), notas: val('tNotas')});
  if (tipo === 'compromisso') Object.assign(x, {duracao: +val('tDur') || 60, local: val('tLocal'), repetir: val('tRep')}); else x.prioridade = val('tPri');
  const want = $('#tCal').classList.contains('on') && !!val('tHora'); x.cal = want;
  if (want && !x.hora) { if (tipo === 'tarefa') x.cal = false; else { toast('Escolha o horário.', true); return; } }
  const btn = $('#tSave'); btn.disabled = true; btn.innerHTML = '<span class="spin"></span>Salvando';
  if (want && !hasTok()) { try { await requestTok(); } catch(e) {} }
  const reps = novo && +val('tRep') ? +val('tRep') : 0;
  const lista = [x];
  if (reps) { const n = REPETICOES[reps] || 5; for (let i = 1; i <= n; i++) { const d = reps === 30 ? somaMesesData(x.data, i) : addDays(x.data, reps * i); lista.push(Object.assign({}, x, {id: uid(), data: d, calEventId: null, serie: x.id})); } x.serie = x.id; }
  // Sem agenda conectada: não tenta (cada tentativa abriria um popup). Na primeira falha, para.
  let falhou = want && !hasTok();
  if (!falhou) for (const it of lista) { try { await syncTarefaCal(it, want); } catch(e) { falhou = true; break; } }
  if (novo) S.tarefas.push(...lista);
  save('tarefas'); ui.agendaDia = x.data; delete gcache[x.data];
  closeSheet(gen); render(false);
  toast(falhou ? 'Salvo no Foco, mas a Google Agenda falhou' : (novo ? (tipo === 'compromisso' ? 'Compromisso salvo' : 'Tarefa criada') + (reps ? ` com ${lista.length} repetições` : '') : 'Atualizado'), falhou);
}
function sheetRotina(r){
  const novo = !r; r = r || {nome:'', dias:[], exercicios:[]};
  openSheet(novo ? 'Nova rotina' : 'Editar rotina', `<form class="form" data-form="rotina" data-id="${r.id || ''}">
    <div class="field"><label for="rNome">Nome</label><input class="inp" id="rNome" value="${esc(r.nome)}" placeholder="Treino A · Peito e tríceps" required autofocus></div>
    <div class="field"><label>Dias da semana</label><div class="toggles" id="rDias">${[1,2,3,4,5,6,0].map(i => `<button type="button" class="${(r.dias||[]).includes(i) ? 'on' : ''}" data-act="tgl" data-v="${i}" aria-label="${DOW[i]}">${DOW1[i]}</button>`).join('')}</div></div>
    <div class="field"><label for="rEx">Exercícios (um por linha: nome, séries x repetições e carga)</label><textarea class="inp" id="rEx" rows="8" placeholder="Supino reto 4x10 40kg&#10;Crucifixo 3x12 14kg&#10;Tríceps corda 3x15 25kg&#10;Prancha 3x45">${esc((r.exercicios||[]).join('\n'))}</textarea><span class="small muted">Sem séries informadas, o app usa 3x12. A carga é opcional.</span><button type="button" class="link small" data-act="rotBib" style="justify-self:start;margin-top:4px">Adicionar da biblioteca</button></div>
    <div class="field"><label for="rNotas">Orientações (opcional)</label><textarea class="inp" id="rNotas" rows="3" placeholder="Ex.: manter 1–3 repetições em reserva">${esc(r.notas || '')}</textarea></div>
    <div class="field"><label for="rDesc">Descanso entre séries</label><select class="inp" id="rDesc">${[30,45,60,75,90,120,150,180].map(v => opt(String(v), v < 60 ? v + ' segundos' : (v / 60 | 0) + (v % 60 ? ':' + pad(v % 60) : '') + ' min', String(r.descanso || 60))).join('')}</select></div>
    <button class="btn pri wide">Salvar rotina</button>
    ${!novo ? `<button type="button" class="btn dan wide" data-act="askDel">Excluir rotina</button>${confirmBox('Excluir esta rotina?', 'delRotina', r.id)}` : ''}
  </form>`);
}
let mealItens = [], mealRes = [];
const itemVals = it => { const gr = it.un === 'g' ? it.q : it.q * it.pg; const f = gr / 100; return {k: it.k * f, p: it.p * f, c: it.c * f, g: it.g * f, gr}; };
function sheetRefeicao(){
  mealItens = [];
  const h = new Date().getHours(), sug = h < 10 ? 'Café da manhã' : h < 15 ? 'Almoço' : h < 18 ? 'Lanche' : h < 22 ? 'Jantar' : 'Ceia';
  const rec = []; const seen = new Set();
  [...S.alimentacao.refeicoes].reverse().forEach(m => { if (m.itens && m.itens.length && !seen.has(m.nome + m.itens.length) && rec.length < 6) { seen.add(m.nome + m.itens.length); rec.push(m); } });
  openSheet('Nova refeição', `<form class="form" data-form="refeicao">
    <div class="field"><label for="mNome">Refeição</label><input class="inp" id="mNome" list="mNomes" value="${sug}" required autocomplete="off"><datalist id="mNomes">${['Café da manhã','Lanche da manhã','Almoço','Lanche','Pré-treino','Pós-treino','Jantar','Ceia'].map(n => `<option value="${n}"></option>`).join('')}</datalist></div>
    ${rec.length ? `<div class="field"><label>Repetir uma recente</label><div class="chips" style="flex-wrap:wrap">${rec.map((m, i) => `<button type="button" class="chip" data-act="repMeal" data-v="${m.id}">${esc(m.nome)} · ${fmt(mealKcal(m))} kcal</button>`).join('')}</div></div>` : ''}
    <div class="field"><label for="mBusca">Adicionar alimento</label><input class="inp" id="mBusca" type="search" placeholder="Ex.: arroz integral, peito frango, açaí" autocomplete="off"><div class="list" id="mRes"></div><span class="small muted" id="mFonte">Carregando a tabela de alimentos…</span></div>
    <div class="card" style="box-shadow:none;padding:12px 14px"><div class="list" id="mItens"></div></div>
    <div class="card" style="box-shadow:none;display:grid;gap:6px;background:var(--accent-soft)" id="mTot"></div>
    <button type="button" class="link small" data-act="mealManual" style="justify-self:start">Não achou? Cadastrar alimento</button>
    <!-- campos do cadastro manual ficam fora do formulário da refeição: um valor inválido aqui não trava "Adicionar refeição" -->
    <div id="mManual" hidden class="card" style="box-shadow:none;display:grid;gap:10px">
      <div class="field"><label for="xN">Nome do alimento</label><input class="inp" id="xN" form="foraDoForm" placeholder="Ex.: Marmita do restaurante"></div>
      <div class="f2"><div class="field"><label for="xPn">Porção</label><input class="inp" id="xPn" form="foraDoForm" value="porção"></div><div class="field"><label for="xK">Calorias da porção</label><input class="inp num" id="xK" form="foraDoForm" step="any" type="number" inputmode="decimal" min="0" placeholder="kcal"></div></div>
      <div class="f3"><div class="field"><label for="xP">Proteína (g)</label><input class="inp num" id="xP" form="foraDoForm" step="any" type="number" inputmode="decimal" min="0" value="0"></div><div class="field"><label for="xC">Carbo (g)</label><input class="inp num" id="xC" form="foraDoForm" step="any" type="number" inputmode="decimal" min="0" value="0"></div><div class="field"><label for="xG">Gordura (g)</label><input class="inp num" id="xG" form="foraDoForm" step="any" type="number" inputmode="decimal" min="0" value="0"></div></div>
      <p class="small muted" style="margin:0">Use o rótulo da embalagem. Se deixar as calorias em branco, calculo pelos macros. O alimento fica salvo para as próximas vezes.</p>
      <button type="button" class="btn sec" data-act="mealSalvarMeu">Salvar e adicionar</button>
    </div>
    <button class="btn pri wide" id="mSave">Adicionar refeição</button></form>`);
  const busca = $('#mBusca');
  let tmr;
  const mostrar = () => {
    const res = buscarAlimentos(busca.value), q = normBusca(busca.value);
    mealRes = res;
    $('#mRes').innerHTML = res.map((a, i) => `<button type="button" class="row rowbtn" data-act="mealAdd" data-v="${i}"><span class="grow" style="min-width:0"><span class="t" style="font-weight:500">${esc(a.principal || a.nome)}${a.receita ? ' <span class="pill ok">receita</span>' : a.meu ? ' <span class="pill">meu</span>' : ''}</span>${a.det ? `<span class="s" style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(a.det)}</span>` : ''}<span class="s num">${a.q100 ? `${fmt(a.k)} kcal por 100 g · P ${fmt(a.p, 1)} · C ${fmt(a.c, 1)} · G ${fmt(a.g, 1)}` : `1 ${esc(a.pn)} · ${fmt(a.k * a.pg / 100)} kcal`}</span></span>${ic('plus','s')}</button>`).join('')
      || (q.length >= 2 ? (BASE ? '<p class="small muted" style="margin:6px 0 0">Nada encontrado. Tente outra palavra ou cadastre o alimento abaixo.</p>' : '<p class="small muted" style="margin:6px 0 0">Carregando a tabela de alimentos…</p>') : '');
  };
  busca.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(mostrar, 120); });
  carregarBase().then(() => { const f = $('#mFonte'); if (f && BASE) f.textContent = `${fmt(BASE.length + ALIMENTOS.length)} alimentos · ${BASE.fontes}`; if (busca.value) mostrar(); });
  drawMeal();
}
function drawMeal(){
  const box = $('#mItens'); if (!box) return;
  box.innerHTML = mealItens.length ? mealItens.map((it, i) => { const v = itemVals(it);
    return `<div class="row"><div class="grow"><div class="t" style="font-weight:500">${esc(it.nome)}</div><div class="s num">${fmt(v.k)} kcal${it.p || it.c || it.g ? ` · P ${fmt(v.p)} · C ${fmt(v.c)} · G ${fmt(v.g)}` : ""}</div>
      <div class="btnrow" style="margin-top:6px;gap:6px;flex-wrap:nowrap"><input class="inp num" style="height:36px;width:76px;flex:none" type="number" inputmode="decimal" min="0" step="${it.un === 'g' ? 10 : 0.5}" value="${it.q}" data-mq="${i}" aria-label="Quantidade">
      ${it.sp ? `<span class="small muted" style="align-self:center;flex:1">${esc(it.pn)}</span>` : ''}<select class="inp" style="height:36px;flex:1;min-width:0" data-mu="${i}" aria-label="Unidade" ${it.sp ? 'hidden' : ''}><option value="p"${it.un !== 'g' ? ' selected' : ''}>${esc(it.pn)} (${fmt(it.pg)} g)</option><option value="g"${it.un === 'g' ? ' selected' : ''}>gramas</option></select></div></div>
      <button type="button" class="round ghost" data-act="mealDel" data-v="${i}" aria-label="Remover">${ic('x','s')}</button></div>`; }).join('')
    : '<p class="small muted" style="margin:0">Nenhum alimento ainda. Busque acima.</p>';
  box.querySelectorAll('[data-mq]').forEach(el => el.addEventListener('input', () => { mealItens[+el.dataset.mq].q = Math.max(0, parseFloat(el.value.replace(',', '.')) || 0); drawTot(); el.closest('.row').querySelector('.s').textContent = (v => `${fmt(v.k)} kcal · P ${fmt(v.p)} · C ${fmt(v.c)} · G ${fmt(v.g)}`)(itemVals(mealItens[+el.dataset.mq])); }));
  box.querySelectorAll('[data-mu]').forEach(el => el.addEventListener('change', () => { const it = mealItens[+el.dataset.mu]; const gr = itemVals(it).gr; it.un = el.value; it.q = it.un === 'g' ? Math.round(gr) : +(gr / it.pg).toFixed(1); drawMeal(); }));
  drawTot();
}
function mealTot(){ return mealItens.reduce((a, it) => { const v = itemVals(it); return {k:a.k+v.k, p:a.p+v.p, c:a.c+v.c, g:a.g+v.g}; }, {k:0,p:0,c:0,g:0}); }
function drawTot(){
  const t = mealTot(), el = $('#mTot'); if (!el) return;
  el.innerHTML = `<div class="sec-row"><span class="muted">Total da refeição</span><b class="num" style="font-size:22px">${fmt(t.k)} kcal</b></div><div class="sec-row small num"><span>Proteína <b>${fmt(t.p)} g</b></span><span>Carbo <b>${fmt(t.c)} g</b></span><span>Gordura <b>${fmt(t.g)} g</b></span></div>`;
}
const DIVISOES = {equilibrada: ['Equilibrada', 30, 40, 30], proteica: ['Mais proteína', 40, 35, 25], lowcarb: ['Low carb', 40, 20, 40]};
function sheetMetas(){
  const m = S.alimentacao.metas || {};
  const kcal0 = m.kcal || (m.p ? kcalOf(m) : '');
  const div0 = m.div || 'equilibrada';
  const pct0 = m.pp ? [m.pp, m.pc, m.pg] : DIVISOES[div0 === 'custom' ? 'equilibrada' : div0].slice(1);
  openSheet('Metas', `<form class="form" data-form="metas">
    <div class="field"><label for="gPeso">Peso alvo (kg)</label><input class="inp num" id="gPeso" type="number" inputmode="decimal" step="0.1" value="${S.peso.meta ?? ''}" placeholder="Opcional"></div>
    <div class="field"><label for="gKcal">Calorias por dia (kcal)</label><input class="inp num" id="gKcal" type="number" inputmode="numeric" min="800" max="6000" step="10" value="${kcal0}" placeholder="2000"></div>
    <div class="field"><label>Divisão dos macros</label>${seg('divMacro', [...Object.entries(DIVISOES).map(([k, v]) => [k, v[0]]), ['custom', 'Minha']], div0)}</div>
    <div class="f3">${[['gPp','Proteína'],['gPc','Carbo'],['gPg','Gordura']].map(([id, l], i) => `<div class="field"><label for="${id}">${l} (%)</label><input class="inp num" id="${id}" type="number" inputmode="numeric" min="0" max="100" value="${pct0[i]}"></div>`).join('')}</div>
    <div class="card" style="box-shadow:none;display:grid;gap:8px" id="gRes"></div>
    <div class="field"><label for="gLiv">Livros por ano</label><input class="inp num" id="gLiv" type="number" inputmode="numeric" min="0" value="${S.livros.meta ?? 12}"></div>
    <input type="hidden" id="gDiv" value="${div0}">
    <button class="btn pri wide">Salvar metas</button></form>`);
  const upd = () => {
    const k = num('gKcal'), pp = num('gPp'), pc = num('gPc'), pg = num('gPg'), tot = pp + pc + pg;
    const g = {p: Math.round(k * pp / 100 / 4), c: Math.round(k * pc / 100 / 4), g: Math.round(k * pg / 100 / 9)};
    $('#gRes').innerHTML = !k ? '<span class="small muted">Informe as calorias para calcular os gramas de cada macro.</span>'
      : `<div class="sec-row"><span>Proteína</span><b class="num">${fmt(g.p)} g</b></div><div class="sec-row"><span>Carboidrato</span><b class="num">${fmt(g.c)} g</b></div><div class="sec-row"><span>Gordura</span><b class="num">${fmt(g.g)} g</b></div>`
        + (tot !== 100 ? `<div class="small down" style="font-weight:600">A soma está em ${fmt(tot)}%. Ajuste para 100%.</div>` : '')
        + (S.peso.items.length && g.p ? `<div class="small muted">${fmt(g.p / pesoSorted().slice(-1)[0].kg, 1)} g de proteína por kg do seu peso atual</div>` : '');
  };
  ['gKcal','gPp','gPc','gPg'].forEach(i => $('#' + i).addEventListener('input', e => { if (i !== 'gKcal') { $('#gDiv').value = 'custom'; markSeg('custom'); } upd(); }));
  upd();
}
function markSeg(k){ const sg = document.querySelector('#sheetBody .seg'); if (!sg) return; sg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === k)); placeThumb(sg); }
let livroInfo = null, livroRes = [];
const capaUrl = u => u ? u.replace(/^http:/, 'https:').replace('&edge=curl', '') : '';
function capaHTML(l, w){ const h = Math.round(w * 1.5); return l.capa ? `<img class="capa" src="${esc(l.capa)}" alt="" width="${w}" height="${h}" loading="lazy" referrerpolicy="no-referrer" style="width:${w}px;height:${h}px" onerror="this.outerHTML='<span class=&quot;capa vazia&quot; style=&quot;width:${w}px;height:${h}px&quot;></span>'">` : `<span class="capa vazia" style="width:${w}px;height:${h}px">${ic('book')}</span>`; }
const comTempo = (u, ms = 8000) => { const c = new AbortController(); const t = setTimeout(() => c.abort(), ms); return fetch(u, {signal: c.signal}).finally(() => clearTimeout(t)); };
async function livrosGoogle(q, pt){
  const u = 'https://www.googleapis.com/books/v1/volumes?q=' + encodeURIComponent(q) + '&maxResults=8&printType=books' + (pt ? '&langRestrict=pt' : '');
  const r = await comTempo(u); if (!r.ok) throw new Error('google ' + r.status);
  const j = await r.json();
  return (j.items || []).map(i => { const v = i.volumeInfo || {}; const ids = v.industryIdentifiers || [];
    return {titulo: v.title + (v.subtitle ? ': ' + v.subtitle : ''), autor: (v.authors || []).join(', '), paginas: v.pageCount || 0, capa: capaUrl((v.imageLinks || {}).thumbnail || (v.imageLinks || {}).smallThumbnail),
      editora: v.publisher || '', ano: (v.publishedDate || '').slice(0, 4), sinopse: (v.description || '').replace(/<[^>]+>/g, ''), categorias: (v.categories || []).join(', '),
      isbn: ((ids.find(x => x.type === 'ISBN_13') || ids.find(x => x.type === 'ISBN_10')) || {}).identifier || ''}; });
}
async function livrosOpenLibrary(q){
  const u = 'https://openlibrary.org/search.json?q=' + encodeURIComponent(q) + '&limit=8&fields=title,subtitle,author_name,first_publish_year,number_of_pages_median,cover_i,isbn,publisher,subject,language';
  const r = await comTempo(u, 10000); if (!r.ok) throw new Error('openlibrary ' + r.status);
  const j = await r.json();
  return (j.docs || []).sort((x, y) => ((y.language || []).includes('por') ? 1 : 0) - ((x.language || []).includes('por') ? 1 : 0)).map(d => {
    const isbn = (d.isbn || []).find(x => x.length === 13 && /^97[89]65|^97[89]85/.test(x)) || (d.isbn || []).find(x => x.length === 13) || (d.isbn || [])[0] || '';
    return {titulo: d.title + (d.subtitle ? ': ' + d.subtitle : ''), autor: (d.author_name || []).slice(0, 3).join(', '), paginas: d.number_of_pages_median || 0,
      capa: d.cover_i ? 'https://covers.openlibrary.org/b/id/' + d.cover_i + '-M.jpg' : '', editora: (d.publisher || [])[0] || '', ano: d.first_publish_year ? String(d.first_publish_year) : '',
      sinopse: '', categorias: (d.subject || []).slice(0, 3).join(', '), isbn}; });
}
async function buscarLivros(q){
  const tentativas = [() => livrosGoogle(q, true), () => livrosGoogle(q, false), () => livrosOpenLibrary(q)];
  let ultimoErro = null, vazio = false;
  for (const t of tentativas) {
    try { const r = await t(); if (r.length) return r; vazio = true; } catch(e) { ultimoErro = e; }
  }
  if (vazio) return [];
  throw ultimoErro || new Error('sem resposta');
}
async function capitulosDe(isbn){
  if (!isbn) return 0;
  try { const r = await fetch('https://openlibrary.org/isbn/' + isbn + '.json'); if (!r.ok) return 0; const j = await r.json();
    const toc = (j.table_of_contents || []).filter(t => (t.level || 0) === 0 && (t.title || t.label));
    const caps = toc.filter(t => /cap[ií]tulo|chapter|^\d+[\.\s]/i.test((t.label || '') + ' ' + (t.title || '')));
    return caps.length >= 3 ? caps.length : toc.length >= 3 ? toc.length : 0; } catch(e) { return 0; }
}
function sheetLivro(l){
  const novo = !l; l = l || {titulo:'', autor:'', paginas:'', lidas:0, prazo:'', capitulos:'', capLidos:0};
  livroInfo = novo ? null : {capa: l.capa, editora: l.editora, ano: l.ano, sinopse: l.sinopse, isbn: l.isbn, categorias: l.categorias};
  openSheet(novo ? 'Novo livro' : 'Editar livro', `<form class="form" data-form="livro" data-id="${l.id || ''}">
    <div class="field"><label for="bT">Título</label><input class="inp" id="bT" value="${esc(l.titulo)}" required ${novo ? 'autofocus' : ''} autocomplete="off" placeholder="Digite o nome do livro"><div class="list" id="bRes"></div><span class="small muted" id="bStatus"></span></div>
    <div id="bInfo">${novo ? '' : livroCard(l)}</div>
    <div class="field"><label for="bA">Autor</label><input class="inp" id="bA" value="${esc(l.autor)}"></div>
    <div class="f2"><div class="field"><label for="bP">Total de páginas</label><input class="inp num" id="bP" type="number" inputmode="numeric" min="1" value="${l.paginas}" required></div>
      <div class="field"><label for="bL">Páginas lidas</label><input class="inp num" id="bL" type="number" inputmode="numeric" min="0" value="${l.lidas}"></div></div>
    <div class="f2"><div class="field"><label for="bC">Capítulos</label><input class="inp num" id="bC" type="number" inputmode="numeric" min="0" value="${l.capitulos || ''}" placeholder="Opcional"></div>
      <div class="field"><label for="bCL">Capítulos lidos</label><input class="inp num" id="bCL" type="number" inputmode="numeric" min="0" value="${l.capLidos || 0}"></div></div>
    <div class="field"><label for="bD">Terminar até</label><input class="inp" id="bD" type="date" value="${l.prazo || ''}"></div>
    <button class="btn pri wide">Salvar livro</button>
    ${!novo ? `<button type="button" class="btn dan wide" data-act="askDel">Excluir livro</button>${confirmBox('Excluir este livro?', 'delLivro', l.id)}` : ''}</form>`);
  const t = $('#bT'); let tmr, seq = 0;
  t.addEventListener('input', () => {
    clearTimeout(tmr); const q = t.value.trim();
    if (q.length < 3) { ($('#bRes') || {}).innerHTML = ''; ($('#bStatus') || {}).textContent = ''; return; }
    ($('#bStatus') || {}).textContent = 'Buscando…';
    tmr = setTimeout(async () => {
      const my = ++seq;
      try { livroRes = await buscarLivros(q); } catch(e) { livroRes = []; if (my === seq) ($('#bStatus') || {}).textContent = navigator.onLine === false ? 'Sem internet. Preencha os dados à mão.' : 'As bases de livros não responderam. Tente de novo em instantes ou preencha à mão.'; console.warn('busca de livros', e); return; }
      if (my !== seq) return;
      ($('#bStatus') || {}).textContent = livroRes.length ? 'Toque no livro certo para preencher' : 'Nenhum livro encontrado. Preencha à mão.';
      $('#bRes').innerHTML = livroRes.map((b, i) => `<button type="button" class="row rowbtn livro-res" data-act="pickLivro" data-v="${i}">${capaHTML(b, 40)}<span class="grow" style="min-width:0"><span class="t" style="display:block">${esc(b.titulo)}</span><span class="s">${esc([b.autor, b.ano, b.paginas ? b.paginas + ' pág.' : ''].filter(Boolean).join(' · '))}</span></span></button>`).join('');
    }, 380);
  });
}
function livroCard(b){
  if (!b || !(b.capa || b.sinopse || b.editora)) return '';
  return `<div class="card livro-info" style="box-shadow:none">${capaHTML(b, 84)}<div class="grow" style="min-width:0;display:grid;gap:4px">
    <b>${esc(b.titulo || '')}</b><span class="small muted">${esc([b.autor, b.editora, b.ano].filter(Boolean).join(' · '))}</span>
    ${b.categorias ? `<span class="small muted">${esc(b.categorias)}</span>` : ''}
    ${b.sinopse ? `<p class="small sinopse">${esc(b.sinopse)}</p>` : ''}</div></div>`;
}
function sheetCurso(c){
  const novo = !c; c = c || {nome:'', plataforma:'', prazo:'', etapas:[]};
  openSheet(novo ? 'Novo curso' : 'Editar curso', `<form class="form" data-form="curso" data-id="${c.id || ''}">
    <div class="field"><label for="uN">Curso</label><input class="inp" id="uN" value="${esc(c.nome)}" required autofocus></div>
    <div class="f2"><div class="field"><label for="uP">Plataforma / escola</label><input class="inp" id="uP" value="${esc(c.plataforma)}"></div>
      <div class="field"><label for="uD">Concluir até</label><input class="inp" id="uD" type="date" value="${c.prazo || ''}"></div></div>
    <div class="field"><label for="uE">Etapas (uma por linha)</label><textarea class="inp" id="uE" rows="7" placeholder="Módulo 1 · Introdução&#10;Módulo 2&#10;Prova final">${esc((c.etapas||[]).map(e => e.nome).join('\n'))}</textarea></div>
    <button class="btn pri wide">Salvar curso</button>
    ${!novo ? `<button type="button" class="btn dan wide" data-act="askDel">Excluir curso</button>${confirmBox('Excluir este curso?', 'delCurso', c.id)}` : ''}</form>`);
}
function sheetSimples(tipo, it){
  const novo = !it, isP = tipo === 'produto';
  it = it || {nome:'', cor: PCORES[S.produtos.length % PCORES.length]};
  openSheet(novo ? (isP ? 'Novo produto' : 'Novo corretor') : (isP ? 'Editar produto' : 'Editar corretor'), `<form class="form" data-form="${tipo}" data-id="${it.id || ''}">
    <div class="field"><label for="sN">Nome</label><input class="inp" id="sN" value="${esc(it.nome)}" required autofocus></div>
    ${isP ? `<div class="field"><label for="sInc">Incorporadora</label><input class="inp" id="sInc" value="${esc(it.inc || '')}"></div>
    <div class="field"><label for="sCom">Comissão que a incorporadora paga (% do VGV)</label><input class="inp" id="sCom" inputmode="decimal" placeholder="Ex.: 4 ou 4,5" value="${it.comissao ? String(it.comissao).replace('.', ',') : ''}"><div class="small muted" style="margin-top:4px">Na sua venda você recebe 40% desse percentual.</div></div>
    <div class="switch"><div><b>Da minha coordenação</b><div class="small muted">Aparece primeiro nas listas · 0,2% do VGV nas vendas</div></div><button type="button" class="sw${it.coord ? ' on' : ''}" id="sCoord" data-act="sw" role="switch" aria-checked="${!!it.coord}"></button></div>` : ''}
    ${isP ? `<div class="field"><label>Cor</label><div class="toggles" id="sCor">${PCORES.map(c => `<button type="button" class="${c === it.cor ? 'on' : ''}" data-act="pickCor" data-v="${c}" style="background:${c};outline:${c === it.cor ? '3px solid var(--fg)' : 'none'};outline-offset:2px" aria-label="Cor"></button>`).join('')}</div></div>` : ''}
    <button class="btn pri wide">Salvar</button>
    ${!novo && it.id !== 'eu' ? `<button type="button" class="btn dan wide" data-act="askDel">Excluir</button>${confirmBox('Excluir? Os clientes ligados continuam salvos.', isP ? 'delProduto' : 'delCorretor', it.id)}` : ''}</form>`);
}

const VIEWS = {hoje: viewHoje, clientes: viewClientes, agenda: viewAgenda, corpo: viewCorpo, estudos: viewEstudos};

/* ================= ações ================= */
function switchTab(k){
  const i = TABS.findIndex(x => x[0] === k); const dir = i > lastTabIdx ? 'from-r' : i < lastTabIdx ? 'from-l' : '';
  lastTabIdx = i; ui.tab = k; renderTabs(); scrollTo({top:0}); render(true, dir);
}
function toast(msg, err){
  if (!err && Date.now() - avisouNaoCarregado < 3500) return; // o aviso de "nada foi salvo" não pode ser coberto por um "salvo!"
  const t = $('#toast'); $('#toastMsg').textContent = msg; t.classList.toggle('err', !!err);
  t.querySelector('.ic svg').innerHTML = err ? '<path d="M12 7v6M12 17h.01"/>' : '<path d="M20 6 9 17l-5-5"/>';
  t.classList.remove('show'); void t.offsetWidth; t.classList.add('show');
  clearTimeout(toast.tm); toast.tm = setTimeout(() => t.classList.remove('show'), err ? 4200 : 2400);
}
const find = (arr, id) => arr.find(x => x.id === id);

const ACT = {
  tab: el => switchTab(el.dataset.v),
  ajustes: sheetAjustes, closeSheet,
  goclientes: el => { ui.clientesFiltroCor = el.dataset.v || 'todos'; ui.clientesEtapa = null; switchTab('clientes'); },
  goprod: el => { ui.clientesFiltroProd = el.dataset.v; ui.clientesFiltroCor = 'todos'; ui.clientesEtapa = null; switchTab('clientes'); },
  gocorpo: el => { ui.corpo = el.dataset.v; switchTab('corpo'); },
  goestudos: el => { ui.estudos = el.dataset.v; switchTab('estudos'); },
  taskgo: el => {
    const k = el.dataset.k;
    if (k === 'cli') return sheetCliente(findCli(el.dataset.id));
    if (k === 'at') return openAtend(el.dataset.id);
    if (k === 'tar' || k === 'comp') return sheetTarefa(find(S.tarefas, el.dataset.id));
    if (k === 'peso') { ui.corpo = 'peso'; switchTab('corpo'); setTimeout(() => { const i = $('#pesoKg'); if (i) i.focus(); }, 450); return; }
    if (k === 'treino') { if (sessao) return abrirSessao(); ui.corpo = 'treino'; return switchTab('corpo'); }
    if (k === 'alim') { ui.corpo = 'alimentacao'; return switchTab('corpo'); }
    if (k === 'ler') { ui.estudos = 'leitura'; return switchTab('estudos'); }
    if (k === 'curso') { ui.estudos = 'cursos'; ui.cursoAberto = cursosAtivos()[0] && cursosAtivos()[0].id; return switchTab('estudos'); }
  },
  contato: el => {
    const c = findCli(el.dataset.id); if (!c) return;
    (c.contatos = c.contatos || []).push(localDT(new Date()));
    if (c.lembrete && c.lembrete.slice(0,10) <= today()) c.lembrete = '';
    if (el.classList.contains('check')) { el.classList.add('on', 'pop'); }
    salvarCli(c); closeSheet();
    setTimeout(() => render(false), RM.matches ? 0 : 380);
    toast(`Retorno de ${c.nome} registrado`);
  },
  avancar: el => {
    const c = findCli(el.dataset.id), i = ETAPAS.indexOf(c.etapa); if (i < 0 || i >= VI) return;
    if (ETAPAS[i+1] === 'Venda') return sheetVenda(c);
    mudarEtapa(c, ETAPAS[i+1]); salvarCli(c); closeSheet(); render(false); toast(`${c.nome} em ${c.etapa}`);
  },
  novoCliente: () => sheetCliente(null),
  vendaConfirmar: el => {
    const c = findCli(el.dataset.id); if (!c) return;
    const u = val('vdUnid'); if (!u) { $('#vdUnid').focus(); return toast('Informe a unidade vendida.', true); }
    mudarEtapa(c, 'Venda'); marcarVenda(c); c.vendaEm = val('vdData') || today(); c.unidade = u;
    const v = parseBRL(val('vdValor')); if (v) c.valor = v;
    salvarCli(c); closeSheet(); render(false); toast(`Venda registrada: ${c.nome} · ${u}`);
  },
  visitaToggle: async () => {
    const f = $('#vForm'), b = $('#vBtn'); f.hidden = !f.hidden;
    b.innerHTML = f.hidden ? ic('plus','s') + 'Agendar visita' : ic('x','s') + 'Não agendar agora';
    if (!f.hidden) { if (!RM.matches) f.animate([{opacity:0, transform:'translateY(-6px)'}, {opacity:1, transform:'none'}], {duration: 300}); await loadDirectory(); const box = $('#vPeople'); if (!box) return;
      const others = Object.entries(people).filter(([u]) => u !== me.uid);
      box.innerHTML = others.length ? others.map(([u, p]) => `<button type="button" class="chip" data-act="pickPerson" data-v="${u}">${esc(p.nome || p.email)}</button>`).join('') : '<span class="small muted">Nenhum parceiro entrou no app ainda.</span>'; }
  },
  visitaFeita: async el => {
    const a = find(atend, el.dataset.id), c = findCli(el.dataset.c); if (!a || !c) return;
    try { await fdb.doc('atendimentos/' + a.id).update({status: 'realizado', atualizado: Date.now()}); } catch(e) { return toast('Não deu para marcar: ' + e.message, true); }
    if (ETAPAS.indexOf(c.etapa) < ETAPAS.indexOf('Visita efetuada')) { mudarEtapa(c, 'Visita efetuada'); salvarCli(c); }
    closeSheet(); render(false); toast(`Visita de ${c.nome} efetuada`);
  },
  abrirCliente: el => sheetCliente(findCli(el.dataset.id)),
  eqMembro: el => { ui.eqEtapa = 'ativos'; sheetEquipeMembro(el.dataset.u); },
  eqCliente: el => sheetEquipeCliente(el.dataset.u, el.dataset.id),
  eqPickGer: el => { const g = el.dataset.v || ''; eqSel.ger = g; const d = (equipesCache || []).find(x => x.id === g); eqSel.cors = new Set(d ? d.corretores : []); renderEqPicker(); },
  eqPickCor: el => { const e = el.dataset.v; eqSel.cors.has(e) ? eqSel.cors.delete(e) : eqSel.cors.add(e); renderEqPicker(); },
  eqSalvar: async () => {
    const g = eqSel.ger, cs = [...eqSel.cors].filter(e => e !== g);
    if (!g) return toast('Escolha o gerente.', true);
    if (!cs.length) return toast('Escolha pelo menos um corretor.', true);
    try { await fdb.doc('equipes/' + g).set({corretores: cs.slice(0, 100)}); toast('Equipe salva'); eqSel.ger = ''; eqSel.cors = new Set(); await carregarEquipes(); if (me.email.toLowerCase() === g) carregarEquipe(); }
    catch(e) { toast('Não deu para salvar: ' + e.message, true); }
  },
  eqEditar: el => { ACT.eqPickGer(el); const b = $('#eqPicker'); if (b) b.scrollIntoView({block: 'start', behavior: 'smooth'}); },
  eqRemover: async el => { const g = el.dataset.v; if (!confirm(`Tirar ${g} de gerente?`)) return;
    try { await fdb.doc('equipes/' + g).delete(); toast('Gerente removido'); carregarEquipes(); } catch(e) { toast('Não deu para remover: ' + e.message, true); } },
  fcor: el => { ui.clientesFiltroCor = el.dataset.v; render(false); },
  fprod: el => { ui.clientesFiltroProd = el.dataset.v; render(false); },
  fetapa: el => { ui.clientesEtapa = el.dataset.v && ui.clientesEtapa !== el.dataset.v ? el.dataset.v : null; render(false); },
  askDel: () => { const c = $('#cfm'); if (c) { c.hidden = false; c.scrollIntoView({behavior: RM.matches ? 'auto' : 'smooth', block: 'center'}); c.animate && c.animate([{opacity:0, transform:'translateY(8px)'}, {opacity:1, transform:'none'}], {duration: 260}); } },
  cfmNo: () => { const c = $('#cfm'); if (c) c.hidden = true; },
  delCliente: async el => { const c = findCli(el.dataset.id); if (!c) return; if (c.calEventId && hasTok()) { try { await cal('calendars/primary/events/' + c.calEventId, {method:'DELETE'}); } catch(e) {} }
    if (c._recebido) { try { await refShare(c._share).update({[c._share.startsWith('a:') ? 'participantes' : 'membros']: firebase.firestore.FieldValue.arrayRemove(me.uid)}); } catch(e) { return toast('Não deu para sair: ' + e.message, true); } closeSheet(); toast('Você não acompanha mais ' + c.nome); return; }
    if (c.shareId) { try { await refShare(c.shareId).delete(); } catch(e) {} }
    S.clientes = S.clientes.filter(x => x.id !== el.dataset.id); save('clientes'); closeSheet(); render(false); toast('Cliente excluído'); },
  shareSalvar: async el => {
    const c = findCli(el.dataset.id); if (!c) return;
    const uids = [...document.querySelectorAll('#shPeople .chip.on')].map(b => b.dataset.v);
    el.disabled = true; el.innerHTML = '<span class="spin"></span>Salvando';
    try { await compartilharCliente(c, uids); toast(uids.length ? `${c.nome} compartilhado com ${uids.length} ${uids.length === 1 ? 'pessoa' : 'pessoas'}` : 'Compartilhamento removido'); closeSheet(); render(false); }
    catch(e) { el.disabled = false; el.textContent = 'Salvar compartilhamento'; toast('Não deu para compartilhar: ' + e.message, true); }
  },
  shareAbrir: async () => {
    const box = $('#shBox'); box.hidden = !box.hidden; if (box.hidden) return;
    if (!RM.matches) box.animate([{opacity:0, transform:'translateY(-6px)'}, {opacity:1, transform:'none'}], {duration: 280});
    await loadDirectory(); const c = findCli(box.dataset.id), sel = new Set(c && c.shareId && sharesMeus[c.shareId] ? sharesMeus[c.shareId].membros : []);
    const others = Object.entries(people).filter(([u]) => u !== me.uid);
    $('#shPeople').innerHTML = others.length ? others.map(([u, p]) => `<button type="button" class="chip${sel.has(u) ? ' on' : ''}" data-act="pickPerson" data-v="${u}">${esc(p.nome || p.email)}</button>`).join('')
      : '<span class="small muted">Ninguém mais entrou no Foco ainda. Mande o link do app para o corretor; depois que ele entrar com o Google, aparece aqui.</span>';
  },
  sw: el => { el.classList.toggle('on'); el.setAttribute('aria-checked', el.classList.contains('on')); if (el.id === 'cDiv') { const b = $('#cDivBox'); if (b) b.hidden = !el.classList.contains('on'); } },
  tgl: el => el.classList.toggle('on'),
  pickPerson: el => el.classList.toggle('on'),
  pickCor: el => { $('#sCor').querySelectorAll('button').forEach(b => { b.classList.remove('on'); b.style.outline = 'none'; }); el.classList.add('on'); el.style.outline = '3px solid var(--fg)'; },
  dia: el => { ui.agendaDia = el.dataset.v; render(false); animateList(); },
  semana: el => { ui.agendaDia = addDays(ui.agendaDia, +el.dataset.v); render(true); },
  conectarPlanilha: async () => { try { await conectarPlanilha(); toast('Planilha criada e clientes copiados'); sheetAjustes(); } catch(e) { toast(e.message === 'sem-token' ? 'A Google não liberou o acesso. Tente de novo.' : e.message, true); } },
  planilhaLer: el => { const on = !el.classList.contains('on'); el.classList.toggle('on', on); el.setAttribute('aria-checked', on); S.prefs = Object.assign({}, S.prefs, {planilhaLer: on}); save('prefs'); planUltimoHash = ''; agendarPlanilha(); toast(on ? 'O Foco vai trazer o que mudar na planilha' : 'O Foco não vai mais ler a planilha'); },
  copiarPlanilha: async () => { try { if (!temTokPlan()) await requestTok(true); await copiarPlanilha(true); toast('Clientes copiados para a planilha'); sheetAjustes(); } catch(e) { toast(e.message === 'sem-token' ? 'A Google não liberou o acesso. Tente de novo.' : e.message, true); } },
  conectarAgenda: async () => { try { await requestTok(); Object.keys(gcache).forEach(k => delete gcache[k]); toast('Google Agenda conectada'); closeSheet(); render(false); } catch(e) { toast(e.message, true); } },
  recarregarDia: () => { delete gcache[ui.agendaDia]; render(false); },
  novoAtend: () => sheetAtend(null),
  novoAgenda: () => sheetNovoAgenda(),
  novoCompromisso: () => sheetTarefa(null, 'compromisso'),
  novaTarefa: () => sheetTarefa(null, 'tarefa'),
  abrirTarefa: el => sheetTarefa(find(S.tarefas, el.dataset.id)),
  tarefaOk: el => {
    const x = find(S.tarefas, el.dataset.id); if (!x) return;
    x.feitaEm = x.feitaEm ? null : today(); save('tarefas');
    if (el.classList.contains('check')) { el.classList.toggle('on', !!x.feitaEm); if (x.feitaEm) el.classList.add('pop'); }
    closeSheet(); setTimeout(() => render(false), RM.matches ? 0 : 360);
    if (x.feitaEm) toast('Tarefa concluída');
  },
  delTarefa: async el => { const x = find(S.tarefas, el.dataset.id); if (x && x.calEventId && hasTok()) { try { await cal('calendars/primary/events/' + x.calEventId, {method: 'DELETE'}); } catch(e) {} }
    S.tarefas = S.tarefas.filter(y => y.id !== el.dataset.id); save('tarefas'); closeSheet(); render(false); toast('Excluído'); },
  abrirAtend: el => openAtend(el.dataset.id),
  delAtend: async el => {
    const a = find(atend, el.dataset.id); if (!a) return;
    try {
      if (a.eventId) { try { await cal(`calendars/primary/events/${a.eventId}?sendUpdates=all`, {method: 'DELETE'}); } catch(e) {} }
      await fdb.doc('atendimentos/' + a.id).update({status: 'cancelado', atualizado: Date.now()});
      closeSheet(); toast('Atendimento cancelado');
    } catch(e) { toast('Não deu para cancelar: ' + e.message, true); }
  },
  sairAtend: async el => {
    const a = find(atend, el.dataset.id); if (!a) return;
    try { await fdb.doc('atendimentos/' + a.id).update({participantes: firebase.firestore.FieldValue.arrayRemove(me.uid)}); closeSheet(); toast('Você saiu do atendimento'); }
    catch(e) { toast('Não deu para sair: ' + e.message, true); }
  },
  subcorpo: el => { ui.corpo = el.dataset.v; render(true); },
  subestudos: el => { ui.estudos = el.dataset.v; render(true); },
  pesoPer: el => { ui.pesoPeriodo = +el.dataset.v; render(false); },
  delPeso: el => { if (!confirm(`Apagar o peso de ${ddmm(el.dataset.v)}?`)) return; S.peso.items = S.peso.items.filter(p => p.data !== el.dataset.v); save('peso'); render(false); toast('Registro apagado'); },
  novaRotina: () => sheetRotina(null),
  importTreino: () => sheetImportTreino(),
  editOrient: () => { openSheet('Orientações do plano', `<div class="form"><textarea class="inp" id="oTxt" rows="14">${esc(S.treinos.orientacoes || '')}</textarea><button type="button" class="btn pri wide" data-act="salvarOrient">Salvar</button></div>`); },
  salvarOrient: () => { S.treinos.orientacoes = val('oTxt'); save('treinos'); closeSheet(); render(false); toast('Orientações salvas'); },
  itColar: () => { const t = $('#itTxt').value.trim(); if (!t) return toast('Cole o texto do treino.', true); mostrarImport(t); },
  itSalvar: () => {
    let n = 0;
    impBlocos.forEach((b, i) => { if (!$('#itOn' + i).classList.contains('on')) return;
      const ex = val('itE' + i).split('\n').map(x => x.trim()).filter(Boolean); if (!ex.length) return;
      S.treinos.rotinas.push({id: uid(), notas: val('itO' + i), nome: val('itN' + i) || b.nome, dias: [...document.querySelectorAll('#itD' + i + ' .on')].map(x => +x.dataset.v), exercicios: ex, descanso: +val('itR' + i) || 60}); n++; });
    if (!n) return toast('Nenhuma rotina marcada para importar.', true);
    if ($('#itG') && val('itG')) S.treinos.orientacoes = val('itG');
    save('treinos'); closeSheet(); render(false); toast(`${n} ${n === 1 ? 'rotina criada' : 'rotinas criadas'}`);
  },
  editRotina: el => sheetRotina(find(S.treinos.rotinas, el.dataset.id)),
  delRotina: el => { S.treinos.rotinas = S.treinos.rotinas.filter(r => r.id !== el.dataset.id); save('treinos'); closeSheet(); render(false); toast('Rotina excluída'); },
  novaRefeicao: () => sheetRefeicao(),
  repMeal: el => { const m = find(S.alimentacao.refeicoes, el.dataset.v); if (!m) return; $('#mNome').value = m.nome; mealItens = m.itens.map(i => Object.assign({}, i)); drawMeal(); },
  mealAdd: el => { const a = mealRes[+el.dataset.v]; if (!a) return; mealItens.push({nome:a.principal || a.nome, k:a.k, p:a.p, c:a.c, g:a.g, pn:a.pn, pg:a.pg, sp: !!a.sp, q: a.q100 ? 100 : 1, un: a.q100 ? 'g' : 'p'}); $('#mBusca').value = ''; $('#mRes').innerHTML = ''; drawMeal(); const last = $('#mItens').lastElementChild; if (last && !RM.matches) last.animate([{opacity:0, transform:'translateY(6px)'}, {opacity:1, transform:'none'}], {duration: 320}); },
  mealDel: el => { mealItens.splice(+el.dataset.v, 1); drawMeal(); },
  mealManual: () => { const b = $('#mManual'); b.hidden = !b.hidden; if (!b.hidden) $('#xN').focus(); },
  mealSalvarMeu: () => {
    const nome = val('xN'); if (!nome) return toast('Dê um nome ao alimento.', true);
    const p = num('xP'), c = num('xC'), g = num('xG'), kd = num('xK');
    if (p < 0 || c < 0 || g < 0 || kd < 0) return toast('Calorias e macros não podem ser negativos.', true);
    const k = kd || kcalOf({p, c, g});
    const meu = {nome, k, p, c, g, pn: val('xPn') || 'porção', pg: 100};
    S.alimentacao.meus = (S.alimentacao.meus || []).filter(m => normNome(m.nome) !== normNome(nome)).concat([meu]);
    save('alimentacao'); mealItens.push(Object.assign({q:1, un:'p'}, meu));
    ['xN','xK'].forEach(i => $('#' + i).value = ''); ['xP','xC','xG'].forEach(i => $('#' + i).value = 0); $('#mManual').hidden = true; drawMeal(); toast(nome + ' salvo nos seus alimentos');
  },
  delRefeicao: el => { if (!confirm('Apagar esta refeição?')) return; S.alimentacao.refeicoes = S.alimentacao.refeicoes.filter(r => r.id !== el.dataset.id); save('alimentacao'); render(false); },
  metas: () => sheetMetas(),
  remReceitas: () => { S.alimentacao.meus = (S.alimentacao.meus || []).filter(m => !m.receita); save('alimentacao'); toast('Receitas removidas'); sheetAjustes(); },
  fechamentos: () => sheetFechamentos(),
  fechMes: el => { if (el.hasAttribute('disabled')) return; const sb = $('#sheetBody'), y = sb.scrollTop; sheetFechamentos(el.dataset.v || el.closest('[data-v]').dataset.v); sb.scrollTop = y; },
  pushOn: async el => { el.disabled = true; el.innerHTML = '<span class="spin" style="width:14px;height:14px"></span>'; try { await ativarPush(); toast('Notificações ativadas'); } catch(e) { toast(e.message, true); } blocoPush(); },
  pushOff: async () => { try { await desativarPush(); toast('Notificações desativadas neste aparelho'); } catch(e) { toast('Não deu para desativar: ' + e.message, true); } blocoPush(); },
  pushTipo: el => { const k = el.dataset.v, on = !el.classList.contains('on'); el.classList.toggle('on', on); el.setAttribute('aria-checked', on); S.prefs = Object.assign({}, S.prefs, {[k]: on}); save('prefs'); },
  pushTeste: async () => {
    const quando = Date.now() + 60e3;
    try { await fdb.doc(`users/${me.uid}/dados/push_teste`).set({itens: [{id: 'teste' + quando, quando, title: 'Teste do Foco', body: 'As notificações estão funcionando.', url: './'}], em: Date.now()}); toast('Teste agendado. Deve chegar em até 15 minutos, mesmo com o app fechado.'); }
    catch(e) { toast('Não deu para agendar o teste: ' + e.message, true); }
  },
  lembreteAuto: el => { const on = !el.classList.contains('on'); el.classList.toggle('on', on); el.setAttribute('aria-checked', on); S.prefs = Object.assign({}, S.prefs, {lembreteAuto: on}); save('prefs'); toast(on ? 'Lembretes na Google Agenda ligados' : 'Lembretes na Google Agenda desligados'); },
  antec: el => { S.prefs = Object.assign({}, S.prefs, {antec: +el.dataset.v}); save('prefs'); el.parentNode.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === el)); placeThumb(el.parentNode); toast(+el.dataset.v ? `Aviso ${el.textContent} antes` : 'Aviso na hora'); },
  outraFrase: () => {
    const q = $('#fraseTxt'), card = $('#fraseCard');
    const swap = () => { ui.fraseOff = (ui.fraseOff || 0) + 1; const tmp = document.createElement('div'); tmp.innerHTML = cardFrase(); card.replaceWith(tmp.firstElementChild); const n = $('#fraseTxt'); if (n && !RM.matches) n.animate([{opacity:0, transform:'translateY(8px)', filter:'blur(4px)'}, {opacity:1, transform:'none', filter:'blur(0)'}], {duration: 460, easing: 'cubic-bezier(.22,.8,.24,1)'}); };
    if (RM.matches || !q) return swap();
    q.animate([{opacity:1}, {opacity:0, transform:'translateY(-6px)', filter:'blur(4px)'}], {duration: 200, easing: 'ease-in'}).onfinish = swap;
  },
  genero: el => { S.prefs = Object.assign({}, S.prefs, {genero: el.dataset.v}); save('prefs'); if ($('#sheetWrap').classList.contains('open')) { el.parentNode.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === el)); placeThumb(el.parentNode); } render(false); toast(el.dataset.v === 'f' ? 'Frases no feminino' : 'Frases no masculino'); },
  divMacro: el => { const k = el.dataset.v; $('#gDiv').value = k; markSeg(k); if (DIVISOES[k]) { ['gPp','gPc','gPg'].forEach((id, i) => $('#' + id).value = DIVISOES[k][i + 1]); } $('#gKcal').dispatchEvent(new Event('input')); },
  novoLivro: () => sheetLivro(null),
  pickLivro: async el => {
    const b = livroRes[+el.dataset.v]; if (!b) return;
    livroInfo = {capa: b.capa, editora: b.editora, ano: b.ano, sinopse: b.sinopse, isbn: b.isbn, categorias: b.categorias};
    $('#bT').value = b.titulo; $('#bA').value = b.autor; if (b.paginas) $('#bP').value = b.paginas;
    $('#bRes').innerHTML = ''; $('#bInfo').innerHTML = livroCard(b);
    const card = $('#bInfo').firstElementChild; if (card && !RM.matches) card.animate([{opacity:0, transform:'scale(.97)'}, {opacity:1, transform:'none'}], {duration: 380, easing: 'cubic-bezier(.22,.8,.24,1)'});
    ($('#bStatus') || {}).textContent = b.isbn ? 'Procurando o número de capítulos…' : 'Capítulos não informados por essa edição. Preencha se quiser.';
    const n = await capitulosDe(b.isbn);
    if (n) { $('#bC').value = n; ($('#bStatus') || {}).textContent = `${n} capítulos encontrados no sumário. Confira e ajuste se precisar.`; }
    else if (b.isbn) ($('#bStatus') || {}).textContent = 'O sumário dessa edição não está disponível. Preencha os capítulos se quiser.';
    if (!b.paginas) $('#bP').focus();
  },
  cap: el => { const l = find(S.livros.items, el.dataset.id); if (!l || !l.capitulos) return;
    const antes = l.capLidos || 0; l.capLidos = Math.min(l.capitulos, antes + 1);
    const alvo = Math.round(l.paginas * l.capLidos / l.capitulos);
    if (alvo > l.lidas) addPages(l.id, 0, alvo); else { save('livros'); render(false); }
    toast(l.capLidos >= l.capitulos ? 'Último capítulo lido' : `Capítulo ${l.capLidos} de ${l.capitulos}`); }, editLivro: el => sheetLivro(find(S.livros.items, el.dataset.id)),
  delLivro: el => { S.livros.items = S.livros.items.filter(r => r.id !== el.dataset.id); save('livros'); closeSheet(); render(false); toast('Livro excluído'); },
  pag: el => addPages(el.dataset.id, +el.dataset.v),
  pagCustom: el => {
    const l = find(S.livros.items, el.dataset.id);
    openSheet('Páginas lidas', `<form class="form" data-form="pag" data-id="${l.id}"><div class="field"><label for="pgN">Quantas páginas você leu hoje?</label><input class="inp num" id="pgN" type="number" inputmode="numeric" min="1" required autofocus></div><div class="field"><label for="pgA">Ou: estou na página</label><input class="inp num" id="pgA" type="number" inputmode="numeric" min="0" max="${l.paginas}" placeholder="${l.lidas}"></div><button class="btn pri wide">Registrar</button></form>`);
    $('#pgA').addEventListener('input', () => { $('#pgN').required = !val('pgA'); });
  },
  novoCurso: () => sheetCurso(null),
  abrirCursoHoje: el => { ui.estudos = 'cursos'; ui.cursoAberto = el.dataset.id; switchTab('estudos'); }, editCurso: el => sheetCurso(find(S.cursos.items, el.dataset.id)),
  delCurso: el => { S.cursos.items = S.cursos.items.filter(r => r.id !== el.dataset.id); save('cursos'); closeSheet(); render(false); toast('Curso excluído'); },
  toggleCurso: el => { ui.cursoAberto = ui.cursoAberto === el.dataset.id ? null : el.dataset.id; render(false); const s = document.querySelector('.steps'); if (s && !RM.matches) s.animate([{opacity:0, transform:'translateY(-6px)'}, {opacity:1, transform:'none'}], {duration: 360, easing: 'cubic-bezier(.22,.8,.24,1)'}); },
  etapa: el => {
    const c = find(S.cursos.items, el.dataset.id), e = c.etapas[+el.dataset.v], antes = !cursoProx(c);
    e.feitaEm = e.feitaEm ? null : today(); el.classList.toggle('on'); if (e.feitaEm) el.classList.add('pop');
    save('cursos'); setTimeout(() => render(false), RM.matches ? 0 : 360);
    if (!antes && !cursoProx(c)) toast(`Curso concluído: ${c.nome}`);
  },
  novoProduto: () => sheetSimples('produto'), editProduto: el => sheetSimples('produto', find(S.produtos, el.dataset.id)),
  novoCorretor: () => sheetSimples('corretor'), editCorretor: el => sheetSimples('corretor', find(S.corretores, el.dataset.id)),
  delProduto: el => { S.produtos = S.produtos.filter(p => p.id !== el.dataset.id); save('produtos'); sheetAjustes(); render(false); },
  delCorretor: el => { S.corretores = S.corretores.filter(p => p.id !== el.dataset.id); S.clientes.forEach(c => { if (c.corretorId === el.dataset.id) c.corretorId = 'eu'; }); save('corretores', 'clientes'); sheetAjustes(); render(false); },
  tema: el => {
    aplicarTema(el.dataset.v);
    el.parentNode.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === el)); placeThumb(el.parentNode);
    const hb = document.querySelector('.tema-btn'); if (hb) hb.innerHTML = ic(el.dataset.v === 'dark' ? 'moon' : el.dataset.v === 'light' ? 'sun' : 'auto');
  },
  temaRapido: el => {
    const ordem = ['auto', 'light', 'dark'], v = ordem[(ordem.indexOf(temaAtual()) + 1) % 3];
    aplicarTema(v); el.innerHTML = ic(v === 'dark' ? 'moon' : v === 'light' ? 'sun' : 'auto');
    el.setAttribute('aria-label', 'Tema: ' + ({auto:'automático', light:'claro', dark:'escuro'})[v] + '. Tocar para trocar');
    if (!RM.matches) el.firstElementChild.animate([{transform:'rotate(-90deg) scale(.6)', opacity:0}, {transform:'none', opacity:1}], {duration: 420, easing: 'cubic-bezier(.34,1.42,.64,1)'});
    toast({auto:'Tema automático (segue o celular)', light:'Tema claro', dark:'Tema escuro'}[v]);
  },
  acessoAdd: async () => {
    const inp = $('#acessoEmail'); const email = (inp && inp.value || '').trim().toLowerCase();
    if (!/^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/.test(email)) return toast('Digite um e-mail válido.', true);
    try { await refAcesso().set({emails: firebase.firestore.FieldValue.arrayUnion(email)}, {merge: true}); inp.value = ''; toast(email + ' liberado'); carregarAcesso(); }
    catch(e) { toast('Não deu para liberar: ' + e.message, true); }
  },
  acessoDel: async el => {
    const email = el.dataset.v; if (!confirm(`Tirar o acesso de ${email}?`)) return;
    try { await refAcesso().set({emails: firebase.firestore.FieldValue.arrayRemove(email)}, {merge: true}); toast('Acesso removido'); carregarAcesso(); }
    catch(e) { toast('Não deu para remover: ' + e.message, true); }
  },
  backup: async () => { const txt = JSON.stringify(S); try { await navigator.clipboard.writeText(txt); toast('Backup copiado'); } catch(e) { toast('Não deu para copiar', true); } },
  sair: async () => { closeSheet(); if (unsubAt) unsubAt(); if (unsubSh) unsubSh(); try { localStorage.removeItem('foco-gtok'); localStorage.removeItem('foco-agenda'); localStorage.removeItem('foco-planilha'); } catch(e) {} tok = null; tokScp = ''; planUltimoHash = ''; planPendente = false; await auth.signOut(); }
};
function animateList(){ const l = document.querySelector('#view .card:last-child .list, #view .card:last-child .empty'); if (l && !RM.matches) l.animate([{opacity:0, transform:'translateY(8px)'}, {opacity:1, transform:'none'}], {duration: 380, easing: 'cubic-bezier(.22,.8,.24,1)'}); }
function openAtend(id){ const a = find(atend, id); if (a) sheetAtend(a); }
function addPages(id, n, abs){
  const l = find(S.livros.items, id); if (!l) return;
  const antes = l.lidas; l.lidas = Math.max(0, Math.min(l.paginas, abs != null ? abs : l.lidas + n));
  const diff = l.lidas - antes; if (diff > 0) S.livros.log.push({data: today(), livroId: id, n: diff});
  let fim = false; if (l.lidas >= l.paginas && !l.concluidoEm) { l.concluidoEm = today(); fim = true; }
  if (l.lidas < l.paginas && l.concluidoEm) l.concluidoEm = null;   // voltou páginas: o livro deixa de estar concluído
  save('livros'); render(false);
  toast(fim ? `Livro concluído: ${l.titulo}` : diff >= 0 ? `+${diff} páginas` : `Página atual: ${l.lidas} (${-diff} a menos)`);
}

const FORMS = {
  cliente: f => saveCliente(f),
  atend: f => saveAtend(f),
  tarefa: f => saveTarefa(f),
  peso: () => {
    const kg = num('pesoKg'), d = val('pesoData'); if (!d) return toast('Escolha a data.', true); if (!(kg >= 20 && kg <= 400)) return toast('Digite um peso entre 20 e 400 kg.', true);
    S.peso.items = S.peso.items.filter(p => p.data !== d); S.peso.items.push({data: d, kg: +kg.toFixed(1)});
    save('peso'); render(false); toast(`${fmt(kg, 1)} kg registrado`);
  },
  rotina: f => {
    if (!val('rNome')) return toast('Dê um nome à rotina.', true);
    const id = f.dataset.id, r = id ? find(S.treinos.rotinas, id) : {id: uid()};
    Object.assign(r, {nome: val('rNome'), notas: val('rNotas'), descanso: +val('rDesc') || 60, dias: [...document.querySelectorAll('#rDias .on')].map(b => +b.dataset.v), exercicios: val('rEx').split('\n').map(s => s.trim()).filter(Boolean)});
    if (!id) S.treinos.rotinas.push(r); save('treinos'); closeSheet(); render(false); toast('Rotina salva');
  },
  refeicao: () => {
    if (!mealItens.length) return toast('Adicione pelo menos um alimento.', true);
    const t = mealTot(), r1 = x => Math.round(x * 10) / 10;
    S.alimentacao.refeicoes.push({id: uid(), data: today(), nome: val('mNome'), kcal: Math.round(t.k), p: r1(t.p), c: r1(t.c), g: r1(t.g), itens: mealItens.map(i => Object.assign({}, i))});
    if (S.alimentacao.refeicoes.length > 1500) S.alimentacao.refeicoes = S.alimentacao.refeicoes.slice(-1500);
    save('alimentacao'); closeSheet(); render(false); toast(`Refeição adicionada · ${fmt(t.k)} kcal`);
  },
  metas: () => {
    const k = num('gKcal'), pp = num('gPp'), pc = num('gPc'), pg = num('gPg');
    if (k && Math.abs(pp + pc + pg - 100) > 0.05) return toast('A divisão dos macros precisa somar 100%.', true);
    S.peso.meta = val('gPeso') ? +num('gPeso').toFixed(1) : null;
    S.alimentacao.metas = k ? {kcal: Math.round(k), div: val('gDiv'), pp, pc, pg, p: Math.round(k * pp / 400), c: Math.round(k * pc / 400), g: Math.round(k * pg / 900)} : null;
    S.livros.meta = Math.round(num('gLiv'));
    save('peso', 'alimentacao', 'livros'); closeSheet(); render(false); toast('Metas salvas');
  },
  livro: f => {
    if (!val('bT')) return toast('Digite o título do livro.', true);
    const id = f.dataset.id, l = id ? find(S.livros.items, id) : {id: uid(), criado: today()};
    Object.assign(l, {titulo: val('bT'), autor: val('bA'), paginas: Math.max(1, Math.round(num('bP'))), lidas: Math.round(num('bL')), prazo: val('bD'), capitulos: Math.round(num('bC')) || 0, capLidos: Math.round(num('bCL')) || 0}, Object.fromEntries(Object.entries(livroInfo || {}).filter(([, v]) => v != null && v !== '')));
    l.capLidos = Math.min(l.capLidos, l.capitulos || l.capLidos);
    l.lidas = Math.min(l.lidas, l.paginas); if (l.lidas >= l.paginas && !l.concluidoEm) l.concluidoEm = today(); if (l.lidas < l.paginas) l.concluidoEm = null;
    if (!id) S.livros.items.push(l); save('livros'); closeSheet(); render(false); toast('Livro salvo');
  },
  pag: f => { closeSheet(); if (val('pgA')) addPages(f.dataset.id, 0, Math.round(num('pgA'))); else addPages(f.dataset.id, Math.round(num('pgN'))); },
  curso: f => {
    if (!val('uN')) return toast('Digite o nome do curso.', true);
    const id = f.dataset.id, c = id ? find(S.cursos.items, id) : {id: uid(), criado: today()};
    const old = c.etapas || []; const nomes = val('uE').split('\n').map(s => s.trim()).filter(Boolean);
    // casa cada etapa com a antiga pela posição entre as de mesmo nome (duas "M1" não trocam de estado entre si)
    const usadas = new Set();
    const etapas = nomes.map(n => { const i = old.findIndex((e, j) => e.nome === n && !usadas.has(j)); if (i >= 0) usadas.add(i); return {nome: n, feitaEm: i >= 0 ? old[i].feitaEm || null : null}; });
    Object.assign(c, {nome: val('uN'), plataforma: val('uP'), prazo: val('uD'), etapas});
    if (!id) { S.cursos.items.push(c); ui.cursoAberto = c.id; } save('cursos'); closeSheet(); render(false); toast('Curso salvo');
  },
  produto: f => {
    if (!val('sN')) return toast('Digite o nome do produto.', true);
    const id = f.dataset.id, p = id ? find(S.produtos, id) : {id: uid()};
    p.nome = val('sN'); p.inc = val('sInc'); { const t = val('sCom').replace(/[%\s]/g, '').replace(',', '.'), n = parseFloat(t); if (t && !(n > 0 && n <= 30)) return toast('Comissão: digite um percentual entre 0 e 30.', true); if (n > 0) p.comissao = Math.round(n * 100) / 100; else delete p.comissao; } p.coord = $('#sCoord').classList.contains('on'); const on = document.querySelector('#sCor .on'); p.cor = on ? on.dataset.v : PCORES[0];
    if (!id) S.produtos.push(p); save('produtos'); sheetAjustes(); render(false);
  },
  corretor: f => {
    if (!val('sN')) return toast('Digite o nome do corretor.', true);
    const id = f.dataset.id, b = id ? find(S.corretores, id) : {id: uid()};
    b.nome = val('sN'); if (!id) S.corretores.push(b); save('corretores'); sheetAjustes(); render(false);
  }
};

Object.assign(ACT, ACT_TREINO);
// Ações que gravam algo: um segundo toque no mesmo botão é ignorado enquanto a primeira não termina (+ 800 ms).
const ACOES_UNICAS = new Set(['avancar','eqSalvar','eqRemover','contato','visitaFeita','sairAtend','tsSalvar','tsFinalizar','mealSalvarMeu','acessoDel',
  'delPeso','delRefeicao','delTreinoFeito','diaTreino','delCliente','delTarefa','delAtend','delRotina','delLivro','delCurso','delProduto','delCorretor']);
const travados = new WeakSet();
function comTrava(alvo, executar){
  if (travados.has(alvo)) return;
  travados.add(alvo);
  const soltar = () => setTimeout(() => travados.delete(alvo), 800);
  try { const r = executar(); if (r && typeof r.then === 'function') r.then(soltar, soltar); else soltar(); }
  catch(err) { soltar(); throw err; }
}
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const fn = ACT[el.dataset.act]; if (!fn) return;
  e.preventDefault();
  if (ACOES_UNICAS.has(el.dataset.act)) comTrava(el, () => fn(el, e)); else fn(el, e);
});
document.addEventListener('change', e => {
  if (e.target.id === 'cEtapa') { const b = $('#cVendaBox'); if (b) b.hidden = e.target.value !== 'Venda'; }
  if (e.target.id === 'cProd') { const l = $('#vLocal'), p = P(e.target.value); if (l && (!l.value || /^Stand /.test(l.value))) l.value = e.target.value && p.nome !== 'Sem produto' ? 'Stand ' + p.nome : ''; }
  const el = e.target.closest('[data-change]'); if (!el) return;
  if (el.dataset.change === 'fprod') { ui.clientesFiltroProd = el.value; render(false); }
  if (el.dataset.change === 'tsDesc' && sessao) { sessao.descanso = +el.value; salvarSessao(); }
  if (el.dataset.change === 'trPeso' && sessao) ACT_TREINO.tsInt(document.querySelector('[data-act=tsInt].on'));
});
document.addEventListener('submit', e => {
  const f = e.target.closest('[data-form]'); if (!f) return;
  e.preventDefault(); const fn = FORMS[f.dataset.form]; if (fn) comTrava(f, () => fn(f));   // duplo "Salvar" não duplica
});

/* ================= login ================= */
let avisoLogin = ''; // motivo que sobrevive ao signOut (ex.: e-mail sem acesso)
function showLogin(msg){
  if (msg) avisoLogin = msg; msg = msg || avisoLogin;
  $('#shell').hidden = true; $('#login').hidden = false;
  requestAnimationFrame(() => requestAnimationFrame(() => { const r = $('#loginRing'); if (r) r.style.strokeDashoffset = 106.8 * .32; }));
  $('#loginErr').textContent = msg || '';
}
async function doLogin(){
  const b = $('#btnLogin'); b.disabled = true; $('#loginErr').textContent = ''; avisoLogin = '';
  const prov = new firebase.auth.GoogleAuthProvider(); prov.setCustomParameters({prompt: 'select_account'});
  try {
    await auth.signInWithPopup(prov);
  } catch(e) {
    if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') { try { await auth.signInWithRedirect(prov); return; } catch(e2) { e = e2; } }
    const m = {'auth/popup-closed-by-user':'Login cancelado.', 'auth/unauthorized-domain':'Este endereço ainda não está liberado no Firebase.', 'auth/network-request-failed':'Sem internet. Tente de novo.'}[e.code] || ('Não deu para entrar: ' + (e.message || e.code));
    $('#loginErr').textContent = m;
  }
  b.disabled = false;
}
$('#btnLogin').addEventListener('click', doLogin);

async function onUser(u){
  if (!u) { me = null; return showLogin(); }
  me = u; $('#login').hidden = true;
  const v = $('#view'); $('#shell').hidden = false; renderTabs();
  v.innerHTML = '<div class="empty" style="padding-top:30vh"><span class="spin" style="width:28px;height:28px;border:3px solid var(--accent);border-right-color:transparent;border-radius:50%;animation:spin .7s linear infinite"></span></div>';
  // Só entra quem está liberado pelas regras do banco. A gravação do próprio perfil é o teste:
  // "permission-denied" = e-mail fora da lista. Sem internet, segue em frente (o cache resolve depois).
  const perfil = fdb.doc('users/' + u.uid).set({nome: u.displayName || '', email: (u.email || '').toLowerCase(), foto: u.photoURL || '', visto: Date.now()}, {merge: true});
  const acesso = await Promise.race([perfil.then(() => 'ok', e => e && e.code === 'permission-denied' ? 'negado' : 'erro'), new Promise(r => setTimeout(() => r('lento'), 6000))]);
  if (acesso === 'negado') {
    const email = u.email || 'sua conta';
    me = null; avisoLogin = `${email} ainda não tem acesso ao Foco. Peça ao administrador para liberar seu e-mail.`; $('#shell').hidden = true; try { await auth.signOut(); } catch(e) {}
    return showLogin(`${email} ainda não tem acesso ao Foco. Peça ao administrador para liberar seu e-mail.`);
  }
  people[u.uid] = {nome: u.displayName, email: u.email, foto: u.photoURL};
  try { await loadUserData(); } catch(e) { toast('Não deu para carregar seus dados. Verifique a conexão.', true); }
  agendarPlanilha();
  watchAtendimentos();
  watchCompartilhados();
  carregarEquipe();
  render(true); placePill();
  sessao = carregarSessao(); if (sessao) { render(false); toast('Você tem um treino em andamento'); }
  registrarSW().then(() => atualizarFilaPush(false));
}

if (!configOk) {
  showLogin('Falta configurar o Firebase (config.js).'); $('#btnLogin').disabled = true;
} else {
  auth.getRedirectResult().catch(e => showLogin('Não deu para entrar: ' + e.message));
  auth.onAuthStateChanged(onUser);
}
addEventListener('beforeunload', () => { if (pending.size) flush(); });
// Atualização automática: compara a versão publicada com a carregada e recarrega sem cache
async function checarVersao(){
  try {
    const r = await fetch('versao.json?t=' + Date.now(), {cache: 'no-store'}); if (!r.ok) return;
    const v = (await r.json()).v;
    if (v && window.FOCO_VERSAO && v !== window.FOCO_VERSAO && !sessionStorage.getItem('foco-up-' + v)) {
      sessionStorage.setItem('foco-up-' + v, '1');
      if (pending.size) await flush();
      location.replace(location.pathname + '?v=' + v + location.hash);
    }
  } catch(e) {}
}
checarVersao();
document.addEventListener('visibilitychange', () => { if (!document.hidden) checarVersao(); });
setInterval(checarVersao, 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (document.hidden && pending.size) flush(); });
})();
