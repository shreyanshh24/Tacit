# Put Tacit online for free (Vercel + Neon)

Your PC keeps its own copy and its own data. The online copy starts empty.

## How it fits together

| Part | On your PC | Online |
| --- | --- | --- |
| Website | `npm run dev` | Vercel |
| Database | PostgreSQL in Docker | Neon |
| Answers | Gemini | Gemini, same key |
| Agents | All four | PR Quality with Gemini only |

After the first setup, every `git push origin v2` updates the site by itself.

## Before you start

- Push the latest code: `git push origin v2`.
- Open `.env.local` on your PC. You will copy some values from it into Vercel.
  Never paste them into a chat, an issue or a commit.

## 1. Create the project

1. Go to <https://vercel.com/signup> and continue with GitHub. Pick the free Hobby plan.
2. Choose **Add New → Project** and import `Tacit`.
3. Open **Environment Variables** and add these:

   | Name | Value |
   | --- | --- |
   | `TACIT_DB_MODE` | `hosted` |
   | `TACIT_ALLOWED_EMAILS` | Your Google email. Only people listed here can create projects. Separate several with commas. |
   | `GOOGLE_CLIENT_ID` | Copy from `.env.local` |
   | `GOOGLE_API_KEY` | Copy from `.env.local` |
   | `LLM_PROVIDER` | `gemini` |
   | `TACIT_GITHUB_KEY` | Make a new one (below). It locks saved GitHub and Jira access. |

   To make the key, run this on your PC and copy the output:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

   Keep it somewhere safe. If it changes, GitHub and Jira must be connected again.
4. Click **Deploy**. This first try is expected to fail, because there is no database yet.

## 2. Add the database

1. In the project, open **Storage**, choose **Neon** and the **Free** plan.
2. Pick the **Singapore** region, so it sits next to the website.
3. Connect it to the Tacit project. Vercel adds `DATABASE_URL` and
   `DATABASE_URL_UNPOOLED` by itself.

## 3. Use the right branch

Open **Settings → Environments → Production → Branch Tracking**, set it to `v2` and save.

## 4. Deploy

Open **Deployments**. Redeploy the newest `v2` one to production, or push any commit to `v2`.
The build creates the tables, downloads the search model and builds the site.
Then open the link Vercel shows, such as `https://tacit-abc.vercel.app`.

## 5. Allow Google sign-in on the new link

1. Open <https://console.cloud.google.com/auth/clients> and your Tacit client.
2. Under **Authorized JavaScript origins**, add the link without a slash at the end.
3. While the Google app is in Testing, add each person under **Audience → Test users**.

Google can take a few minutes to apply this.

## 6. Connect GitHub (only needed for PR Quality)

A GitHub App can have more than one callback address, so your PC keeps working.

1. In your GitHub App settings, add `https://YOUR-LINK/api/github/callback` as a callback URL.
2. In Vercel, add `TACIT_ORIGIN` (`https://YOUR-LINK`), then `GITHUB_CLIENT_ID`,
   `GITHUB_CLIENT_SECRET` and `GITHUB_APP_SLUG` from `.env.local`.
3. Redeploy, then connect GitHub in Tacit's Settings.

## Check it works

1. Sign in, write your name and create a project.
2. In Chat, save a note with `/capture`, then ask about it.
3. In Settings, make a project code. Join with a second Google account and let it in.

## Limits to know

- Vercel's Hobby plan is for personal, non-commercial use. A business needs a paid plan.
- The database sleeps when nobody uses it, so the first page can be slow.
- One request can run for five minutes. Very large imports may need to be split.
- Gemini's free limits apply to everyone together.
- Neon's free plan keeps only a short history. Export anything you cannot lose.
- Anyone with a Google account can sign in. They see nothing and cannot use
  Gemini until a project owner lets them in.

## If something breaks

| What you see | What to do |
| --- | --- |
| Build fails on `better-sqlite3` | Vercel is not using Node 22. Set **Settings → Build and Deployment → Node.js Version** to `22.x`, then redeploy |
| Build says `Hosted mode needs DATABASE_URL` | Finish step 2, then redeploy |
| Build says `Set TACIT_DB_MODE=hosted first` | Add that variable, then redeploy |
| Build says the database is missing tables | The setup was cut short. Use a new, empty Neon database |
| Google shows an origin error | Check step 5. The link must match exactly |
| "Ask the owner of a project for its code" | Add your email to `TACIT_ALLOWED_EMAILS`, then redeploy |

## How hosted mode works

`TACIT_DB_MODE=hosted` turns off everything that needs local programs, local
files or a permanent process. GitHub is read through its web API. Agent jobs use
the same queue, and the request that adds a job also runs it. The search model
is part of the build and is checked against a fixed hash. `scripts/hosted-setup.ts`
only fills an empty database and never changes existing tables.
