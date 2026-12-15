# server/: the online demo

A copy of the app on a web server, so someone without the boat (e.g. the teacher) can try it
in a browser. It is the same code as the desktop app, started with `python -m app --demo`:

- **simulated boat only**: no Bluetooth, it cannot reach a real boat;
- listens on all interfaces, port from `$PORT` (the hosting service sets it);
- accepts pages from its own web address (the desktop app accepts only `localhost`);
- no "Open folder" button (a server has nobody at its screen); SD imports up to 5 MB;
- the top bar says **SIMULATED BOAT · ONLINE DEMO**.

There is **one** simulated boat: everyone who has the page open sees and drives the same
boat. There is no login. Routes, runs and logs live in `/data` in the container and are
wiped whenever the server restarts.

## Hosting: Render, free plan

[Render](https://render.com) builds the Docker image from this repository and runs it for
free, no card needed. Limits of the free plan (December 2026, check render.com/docs/free):

- it **sleeps after 15 minutes without visitors** and takes about a minute to wake up on the
  next visit: open the link yourself a minute before you send it or demo it;
- 512 MB RAM, a small share of a CPU: plenty for the simulator;
- 750 free hours a month: one service can run all month;
- Render may restart a free service at any time (the demo starts fresh then).

Sources disagree on whether an open WebSocket counts as a visit. If the page shows the
backend as lost after a long time open, reload it.

## Set it up (once)

1. Push this repository to GitHub (it may stay private).
2. Sign up at render.com with your GitHub account and let it see this repository.
3. **New → Blueprint**, pick the repository. Render reads `render.yaml` in the repository
   root (a free Docker web service named `boat-companion-demo`, built from
   `server/Dockerfile`). Click **Apply**.
   Without the blueprint: **New → Web Service**, the repository, language **Docker**,
   Dockerfile path `server/Dockerfile`, instance type **Free**.
4. The first build takes a few minutes (it builds the frontend, then the backend). The
   address is shown at the top, e.g. `https://boat-companion-demo.onrender.com` (Render
   adds a suffix if the name is taken).
5. Open it, check the top bar says ONLINE DEMO, and send the link.

## Updating it

`autoDeploy` is off, so pushing does not change the demo by surprise. After a push:
Render dashboard → the service → **Manual Deploy → Deploy latest commit**.

## Trying the image on your own PC (optional, needs Docker)

From the repository root:

```
docker build -f server/Dockerfile -t boat-demo .
docker run --rm -p 10000:10000 boat-demo
```

Then open http://localhost:10000.

## Files

- `server/Dockerfile`: builds the frontend (Node), then a small Python image with only the
  web-server packages from `backend/requirements.txt` (no Bluetooth, tests or PyInstaller).
- `render.yaml` (repository root): the Render blueprint.
- `.dockerignore` (repository root): keeps the virtual environments, node_modules, firmware
  and docs out of the build.
