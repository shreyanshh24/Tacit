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
   | `TACIT_ADMIN_EMAILS` | Your Google email. You decide who can create projects. Separate several with commas. |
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
The build creates the tables or adds new ones, downloads the search model, makes
the shared sample project and builds the site.
Then open the link Vercel shows, such as `https://tacit-abc.vercel.app`.

## 5. Allow Google sign-in on the new link

1. Open <https://console.cloud.google.com/auth/clients> and your Tacit client.
2. Under **Authorized JavaScript origins**, add the link without a slash at the end.
3. While the Google app is in Testing, add each person under **Audience → Test users**.

Google can take a few minutes to apply this.

## 6. Connect GitHub (only needed for PR Quality)

A GitHub App can have more than one callback address, so your PC keeps working.

1. In your GitHub App settings, add `https://YOUR-LINK/api/github/callback` as a callback URL.
   To let other people connect their own repositories, also choose **Make public** under
   **Advanced**. That lets them install the app. It does not share your code.
2. In Vercel, add `TACIT_ORIGIN` (`https://YOUR-LINK`), then `GITHUB_CLIENT_ID`,
   `GITHUB_CLIENT_SECRET` and `GITHUB_APP_SLUG` from `.env.local`.
3. Redeploy, then connect GitHub in Tacit's Settings.

## 7. Decide who gets in

Visitors see the public page. **Get access** signs them in with Google, then asks what
they would use Tacit for. Open `https://YOUR-LINK/admin`, or **Who can use Tacit** in
your account menu, to accept or decline them. You accept a person once. They can then
open the sample and, if their role is Project Manager, create projects, and their teammates join with a project code
without needing you. Questions from the contact form are on the same page.

| Link | For |
| --- | --- |
| `/` | New visitors. People who are signed in go straight to their project. |
| `/app` | People who already use Tacit. It never shows the public page. |
| `/about` | The public page, for people who are signed in. |

To get an email for each request and question:

1. Sign up at <https://resend.com> with the same address as `TACIT_ADMIN_EMAILS`.
   Without your own domain, Resend delivers only to that address.
2. Create an API key and add it in Vercel as `RESEND_API_KEY`. Redeploy.

Tacit does not email the people you accept. **Email them** opens your own mail app
with the message written.

Your name, photo and demo video for the public page are in `lib/site.ts`.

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
- Anyone with a Google account can sign in, but only people you accept can create
  projects or open the sample. Others can join a project when its owner lets them in.
- Each person can cause 60 model calls a day, about 30 Chat questions. Set
  `TACIT_DAILY_AI` to change it. A pull request review counts as 4.
- A person can have 3 projects, which you can change on the admin page. A project
  can have 10 people.

## If something breaks

| What you see | What to do |
| --- | --- |
| Build fails on `better-sqlite3` | Vercel is not using Node 22. Set **Settings → Build and Deployment → Node.js Version** to `22.x`, then redeploy |
| Build says `Hosted mode needs DATABASE_URL` | Finish step 2, then redeploy |
| Build says `Set TACIT_DB_MODE=hosted first` | Add that variable, then redeploy |
| Build says the database is missing tables | The setup was cut short. Use a new, empty Neon database |
| You cannot see the admin page | Check `TACIT_ADMIN_EMAILS` is the Google email you sign in with, then redeploy |
| Google shows an origin error | Check step 5. The link must match exactly |

## How hosted mode works

`TACIT_DB_MODE=hosted` turns off everything that needs local programs, local
files or a permanent process. GitHub is read through its web API. Agent jobs use
the same queue, and the request that adds a job also runs it. The search model
is part of the build and is checked against a fixed hash. `scripts/hosted-setup.ts`
only fills an empty database and never changes existing tables.
