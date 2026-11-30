-- Cadastro de usuários por convite.
--
-- 1) Padrões mais restritivos: quem é liberado sem perfil explícito entra só
--    como Visualizador e sem IA (antes: Editor com IA). O formulário de convite
--    sempre informa os dois campos; isto é só a rede de segurança.
alter table public.usuarios_autorizados alter column role set default 'visualizador';
alter table public.usuarios_autorizados alter column pode_usar_ia set default false;

-- 2) Lista de acessos com a situação de cada conta no Supabase Auth
--    (convite pendente, ativo, último acesso). auth.users não é exposto pela
--    API, por isso a função é SECURITY DEFINER e confere eh_admin() antes de
--    devolver qualquer linha.
create or replace function public.listar_acessos()
returns table (
  email text,
  role text,
  pode_usar_ia boolean,
  nome text,
  criado_em timestamptz,
  criado_por text,
  tem_conta boolean,
  convidado_em timestamptz,
  confirmado_em timestamptz,
  ultimo_acesso_em timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.eh_admin() then
    raise exception 'Só administradores podem listar os acessos' using errcode = '42501';
  end if;
  return query
    select a.email, a.role, a.pode_usar_ia, a.nome, a.criado_em, a.criado_por,
           (u.id is not null), u.invited_at, u.email_confirmed_at, u.last_sign_in_at
      from public.usuarios_autorizados a
      left join auth.users u on lower(u.email) = lower(a.email)
     order by a.criado_em asc;
end;
$$;

revoke all on function public.listar_acessos() from public, anon;
grant execute on function public.listar_acessos() to authenticated;
