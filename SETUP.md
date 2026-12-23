# Set up Foldway

You need Git, Python 3.8 or later, the Supabase CLI and a new Supabase project. A separate project gives your copy its own users and files. [Install the Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started)

## 1. Get the source

```sh
git clone https://github.com/Vishaljadaun/Foldway.git
cd Foldway
```

## 2. Set up Supabase

Create a project in the Supabase dashboard. Copy the project reference, project URL and publishable key from the project's **Connect** dialog or **Settings → API Keys**. The publishable key starts with `sb_publishable_`. Only this key belongs in the frontend.

Keep Email enabled under Authentication. Users sign in with a username. Foldway maps it to an internal address and confirms the account during registration. You can disable **Allow new users to sign up** in the Auth settings to route all new registrations through Foldway's registration function, which uses the admin API.

Run these commands from the repository root. Replace `YOUR_PROJECT_REF` with the reference of your new project.

```sh
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase db push
supabase functions deploy foldway-register
supabase functions deploy foldway-drive
```

The migrations create the private bucket, database functions and access policies. The Edge Functions use the credentials supplied by the hosted Supabase runtime. If registration returns “App key is missing” with the correct project key, set a function secret named `FOLDWAY_PUBLISHABLE_KEY` to the same publishable key used by the frontend.

## 3. Run the app locally

In PowerShell, replace both sample values with the ones from your project.

```powershell
$env:SUPABASE_URL = "https://YOUR_PROJECT_REF.supabase.co"
$env:SUPABASE_PUBLISHABLE_KEY = "sb_publishable_YOUR_KEY"
python build.py
python -m http.server 8000 --bind 127.0.0.1 --directory dist
```

On macOS or Linux, use the following commands.

```sh
export SUPABASE_URL="https://YOUR_PROJECT_REF.supabase.co"
export SUPABASE_PUBLISHABLE_KEY="sb_publishable_YOUR_KEY"
python3 build.py
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

Open [localhost:8000](http://localhost:8000). The local server serves the interface. Your Supabase project stores the files.

## 4. Put it on Render

In the Render dashboard, choose **New → Blueprint** and connect your copy of this repo. Render reads `render.yaml`. Enter the same two environment variables from step 3 and deploy. The build command is `python3 build.py` and the publish directory is `dist`.

Open the HTTPS address Render assigns. Anyone with that link can register. On a phone, open it in a browser and choose **Install app** or **Add to Home Screen**.

## Check your setup

Create a test account and upload a small file. Sign in to the same account in a second browser and download it. Check **Activity** for the upload and download entries. A second account should open with an empty drive. To check the quota, fill all ten slots with small files, try one more, then delete one and retry.
