# Clothing billing app: project rules

Billing and inventory web app for a clothing shop and online sales in India.
Stack: React, Vite, TypeScript, Tailwind, Supabase (Postgres, Auth, Row Level Security). Static build for Cloudflare Pages.

## Rules
- Store money as integer paise, never floating point.
- Saving a bill, its items, payments and stock changes happens in one database transaction (a Postgres function).
- Invoice numbers are sequential per financial year (April to March), unique, max 16 characters, never reused.
- Saved bills are never deleted or edited; use cancel or credit note.
- Every table has Row Level Security. Roles: owner and cashier. Cashiers cannot see purchase cost or profit.
- GST rates live in a settings table with an effective date, not in code.
- Schema changes go in SQL migration files (supabase/migrations).
- Never commit .env files. Never use the Supabase service_role key in the app.
- Explain things in simple language.
