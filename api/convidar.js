// Vercel Edge Function — convite de novos usuários.
//
// Por que isto existe: o cadastro deixou de ser aberto ("Criar conta" na tela
// de login). Agora só um administrador cadastra alguém, e a pessoa recebe por
// e-mail um link para definir a própria senha. Enviar o convite exige a
// service role key do Supabase, que nunca pode ir para o navegador — por isso
// esta função roda no servidor e confere, a cada chamada, se quem pediu é
// administrador.
//
// Variáveis de ambiente (painel da Vercel → Settings → Environment Variables):
//   SUPABASE_SERVICE_ROLE_KEY (obrigatória) — Supabase → Project Settings → API Keys.
//   SUPABASE_URL              (opcional)    — padrão: o projeto da ROCONTEC.
//
// Requisição: POST, cabeçalho "Authorization: Bearer <access_token do admin>", corpo JSON:
//   { acao: 'convidar', email, nome, role, pode_usar_ia, redirect_to }
//   { acao: 'reenviar', email, redirect_to }

export const config = { runtime: 'edge' };

var SB_URL_PADRAO = 'https://nfkzbwzlclsayhlfgbku.supabase.co';
var ROLES = ['visualizador', 'editor', 'admin'];
var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}
function erro(msg, status, code) {
  return json({ error: { message: msg, code: code || null } }, status);
}

async function lerJson(r) {
  try { return await r.json(); } catch (e) { return null; }
}
function msgDe(j, padrao) {
  return (j && (j.msg || j.message || j.error_description || j.error)) || padrao;
}

export default async function handler(req) {
  if (req.method !== 'POST') return erro('Método não permitido.', 405);

  var sbUrl = (process.env.SUPABASE_URL || SB_URL_PADRAO).replace(/\/+$/, '');
  var serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) {
    return erro('Convites não configurados: falta SUPABASE_SERVICE_ROLE_KEY nas variáveis de ambiente da Vercel.', 500, 'nao_configurado');
  }
  var svc = { 'apikey': serviceKey, 'Authorization': 'Bearer ' + serviceKey, 'Content-Type': 'application/json' };

  /* ── 1. Quem está pedindo? O token do usuário é validado pelo próprio Supabase Auth. ── */
  var auth = req.headers.get('authorization') || '';
  var token = auth.replace(/^Bearer\s+/i, '');
  if (!token) return erro('Faça login novamente.', 401, 'sem_sessao');
  var rUser = await fetch(sbUrl + '/auth/v1/user', { headers: { 'apikey': serviceKey, 'Authorization': 'Bearer ' + token } });
  var quem = await lerJson(rUser);
  if (!rUser.ok || !quem || !quem.email) return erro('Sessão expirada. Faça login novamente.', 401, 'sem_sessao');
  var emailAdmin = String(quem.email).toLowerCase();

  /* ── 2. É administrador? ── */
  var rAdm = await fetch(sbUrl + '/rest/v1/usuarios_autorizados?select=role&email=eq.' + encodeURIComponent(emailAdmin), { headers: svc });
  var adm = await lerJson(rAdm);
  if (!rAdm.ok || !Array.isArray(adm) || !adm.length || adm[0].role !== 'admin') {
    return erro('Só administradores podem convidar usuários.', 403, 'nao_admin');
  }

  /* ── 3. Dados do convite ── */
  var body = await lerJson(req);
  if (!body) return erro('Corpo da requisição inválido.', 400);
  var acao = body.acao === 'reenviar' ? 'reenviar' : 'convidar';
  var email = String(body.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return erro('Informe um e-mail válido.', 400, 'email_invalido');
  var redirectTo = typeof body.redirect_to === 'string' && /^https:\/\//.test(body.redirect_to) ? body.redirect_to : '';

  var rEx = await fetch(sbUrl + '/rest/v1/usuarios_autorizados?select=email,role,nome&email=eq.' + encodeURIComponent(email), { headers: svc });
  var ex = await lerJson(rEx);
  if (!rEx.ok) return erro('Falha ao consultar a lista de acessos.', 502);
  var existente = Array.isArray(ex) && ex.length ? ex[0] : null;

  var nome = '';
  var inseriu = false;
  if (acao === 'convidar') {
    if (existente) {
      return json({ error: { message: 'Este e-mail já tem acesso.', code: 'ja_existe' }, role: existente.role, nome: existente.nome || '' }, 409);
    }
    var role = ROLES.indexOf(body.role) >= 0 ? body.role : 'visualizador';
    nome = String(body.nome || '').trim().slice(0, 120);
    var rIns = await fetch(sbUrl + '/rest/v1/usuarios_autorizados', {
      method: 'POST',
      headers: Object.assign({}, svc, { 'Prefer': 'return=minimal' }),
      body: JSON.stringify([{ email: email, nome: nome || null, role: role, pode_usar_ia: body.pode_usar_ia === true, criado_por: emailAdmin }])
    });
    if (!rIns.ok) {
      var jIns = await lerJson(rIns);
      if (rIns.status === 409) return erro('Este e-mail já tem acesso.', 409, 'ja_existe');
      return erro(msgDe(jIns, 'Falha ao liberar o e-mail.'), 502);
    }
    inseriu = true;
  } else {
    if (!existente) return erro('Este e-mail não está na lista de acessos.', 404, 'nao_encontrado');
    nome = existente.nome || '';
  }

  /* ── 4. Envia o convite pelo Supabase Auth ── */
  var rInv = await fetch(sbUrl + '/auth/v1/invite' + (redirectTo ? '?redirect_to=' + encodeURIComponent(redirectTo) : ''), {
    method: 'POST',
    headers: svc,
    body: JSON.stringify({ email: email, data: nome ? { nome: nome } : {} })
  });
  if (rInv.ok) return json({ ok: true, status: 'convite_enviado' });

  var jInv = await lerJson(rInv);
  var msg = msgDe(jInv, '');
  var codigo = (jInv && (jInv.error_code || jInv.code)) || '';
  /* A pessoa já tem conta (ex.: criou pelo cadastro antigo): o acesso está
     liberado e ela já consegue entrar com a senha dela — não é erro. */
  if (codigo === 'email_exists' || /already (been )?registered|already exists/i.test(msg)) {
    return json({ ok: true, status: 'ja_tem_conta' });
  }
  /* Falhou de verdade: desfaz a liberação para o admin poder tentar de novo. */
  if (inseriu) {
    await fetch(sbUrl + '/rest/v1/usuarios_autorizados?email=eq.' + encodeURIComponent(email), { method: 'DELETE', headers: svc }).catch(function() {});
  }
  if (rInv.status === 429 || codigo === 'over_email_send_rate_limit') {
    return erro('Limite de e-mails do Supabase atingido. Tente de novo mais tarde.', 429, 'limite_email');
  }
  return erro(msg || 'Falha ao enviar o convite.', 502, codigo || null);
}
