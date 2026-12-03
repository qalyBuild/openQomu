-- Cola de arranque del sync: el plan gratuito de Workers corta a ~50
-- subpeticiones por invocación, así que el primer recorrido del árbol de Drive
-- se hace por pasos entre ejecuciones del cron.

alter table public.drive_connections add column if not exists bootstrap text[];
