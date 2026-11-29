-- Обновление базы для новой кнопки «Разложить» (ноябрь 2026).
-- Supabase -> SQL Editor -> New query -> вставить -> Run. Повторный запуск безопасен.
alter table public.messages add column if not exists focus text;
