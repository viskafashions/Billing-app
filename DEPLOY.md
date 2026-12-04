# Put the shop app on the internet (GitHub + Cloudflare Pages)

Before you start, on your computer, inside the project folder:
1. `npm install` then `npm run build`. It must finish without red errors. (Cloudflare runs the same command.)
2. Check that `.env.local` is NOT going to GitHub: `git status` must never list a file named `.env.local`.

## A. GitHub (the place Cloudflare reads your code from)
1. github.com > New repository. Name: `cloth-billing`. Choose **Private**. Do not add a README. Create.
2. In the project folder (the one with package.json), run:
   git init
   git add .
   git status            <- look through the list: no .env.local, no node_modules
   git commit -m "First version"
   git branch -M main
   git remote add origin https://github.com/YOUR-NAME/cloth-billing.git
   git push -u origin main
   (GitHub Desktop works too: "Add local repository", then "Publish repository" with "Keep this code private" ticked.)

## B. Cloudflare Pages
1. dash.cloudflare.com > **Workers & Pages** > **Create application**.
2. At the bottom, click the link to continue to **Pages** ("Get started" / "Continue to Pages"),
   then **Import an existing Git repository**. Connect GitHub. Allow access to ONLY the `cloth-billing` repository.
3. Pick the repository > **Begin setup**.
4. Project name: anything (it becomes `NAME.pages.dev`). Production branch: `main`.
5. Build settings: Framework preset **Vite** (or None). Build command `npm run build`. Output directory `dist`.
6. **Environment variables** (add both, "Production"):
   - `VITE_SUPABASE_URL`      = your Supabase project URL (https://xxxx.supabase.co)
   - `VITE_SUPABASE_ANON_KEY` = the **anon / publishable** key. NEVER the secret or service_role key.
   (Supabase > Project Settings > API.) These are read when the site is built, so after changing them you must redeploy.
7. **Save and Deploy**. Wait for the build to finish (2 to 4 minutes). Open the `.pages.dev` address.
8. If the build fails: open the build log, copy the red lines and send them to me.

### If you cannot find the Pages link (Cloudflare is moving new projects to "Workers")
Use Workers Builds instead: pick the repository, build command `npm run build`, deploy command `npx wrangler deploy`,
and add the same two variables. Also add a file `wrangler.jsonc` at the project root:
   { "name": "cloth-billing", "compatibility_date": "2026-12-04",
     "assets": { "directory": "./dist/", "not_found_handling": "single-page-application" } }
and delete `public/_redirects` (the file above replaces it). Commit and push.

## C. Tell Supabase your site address
Supabase > Authentication > URL Configuration: set **Site URL** to your `https://NAME.pages.dev` address and add it
under Redirect URLs. (Needed for password-reset links.)

## D. Every change after this
Unzip the new files over the project, `npm run build` to check, then `git add .`, `git commit -m "what changed"`, `git push`.
Cloudflare rebuilds by itself and the live site updates in a few minutes. Database changes (new .sql files) are run
by hand in Supabase > SQL Editor, in number order, BEFORE you push the matching code.
