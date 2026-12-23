# Foldway

Foldway is a private file drive. Upload a file on your laptop, sign in on your phone and download it there. Anyone can create an account with a username and password. Each account has its own files and activity history.

[Open Foldway](https://myfoldway.vercel.app/) · [Set up your own copy](SETUP.md)

## Using the drive

You can upload any file type, search by filename, download the original or delete it. Each account has **10 file slots**, with a **50 MB limit per file** (50,000,000 bytes). When the drive is full, delete a file to make room. Uploads in progress also reserve a slot.

After signing up, open **Account recovery**, generate a one-time code and keep it somewhere safe. It lets you reset a forgotten password without email. Closing or reloading the app signs you out on that device. You can install Foldway from a supported browser and open it from your home screen.

## How it works

The frontend is plain JavaScript. Supabase Auth handles sign-in and stores password hashes. Files go into a private Supabase Storage bucket. Two Edge Functions handle registration and drive requests, and PostgreSQL enforces the file count when uploads happen at the same time.

The activity view shows account events, uploads, downloads started, deletions, submitted searches and blocked uploads. Deleting a file releases its slot and removes its contents from storage. Its filename stays in the activity history. The offline screen lets you know when the connection is down. Opening the drive and downloading files require an internet connection.

## Source

| Path | Contents |
| --- | --- |
| `public/` | Drive interface, app icons and offline screen |
| `supabase/functions/` | Registration, sign-in, recovery and file operations |
| `supabase/migrations/` | Storage bucket, access policies, quotas and activity log |
| `build.py` | Builds the frontend in `dist/` |
| `render.yaml` | Render static site configuration |
