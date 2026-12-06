#!/usr/bin/env bash
# Runs all migrations + RLS tests on a throwaway LOCAL PostgreSQL (needs psql and a local server, run as a superuser).
# No PostgreSQL? Use `npm run test:db` instead (in-memory PGlite).
set -e; D=hp_test
psql -q -c "drop database if exists $D" -c "drop role if exists anon" -c "drop role if exists authenticated" -c "drop role if exists service_role" -c "create database $D"
psql -q -v ON_ERROR_STOP=1 -v stubs=1 -d $D -f supabase/tests/rls_test.sql
for f in supabase/migrations/*.sql; do psql -q -v ON_ERROR_STOP=1 -d $D -f "$f"; done
for f in supabase/tests/*.sql; do psql -q -v ON_ERROR_STOP=1 -d $D -f "$f" 2>&1 | grep -E "PASS|FAIL|ERROR"; done
