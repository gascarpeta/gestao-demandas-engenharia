-- Prepara a conta exclusiva da aplicação para acessar o banco.
\getenv app_password APP_DB_PASSWORD
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE ROLE engenharia_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'app_password';
GRANT CONNECT ON DATABASE engenharia TO engenharia_app;
