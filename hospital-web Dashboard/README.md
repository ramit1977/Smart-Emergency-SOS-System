# Hospital And Ambulance Webpages

This repo currently holds two separate React webpages:

- `./` -> ambulance dashboard
- `./hospital-dashboard-new` -> hospital dashboard

## Run locally

Ambulance dashboard:

1. `cd hospital-web`
2. `npm install`
3. `npm start`

Runs by default on `http://localhost:3000`.

Hospital dashboard:

1. `cd hospital-web/hospital-dashboard-new`
2. `npm install`
3. `set PORT=3001 && npm start`

Runs on `http://localhost:3001`.

## Cross-links

Ambulance dashboard optional env var:

- `REACT_APP_HOSPITAL_DASHBOARD_URL`

Hospital dashboard optional env var:

- `REACT_APP_AMBULANCE_DASHBOARD_URL`

If unset, the apps use:

- ambulance dashboard: `http://localhost:3000`
- hospital dashboard: `http://localhost:3001`
