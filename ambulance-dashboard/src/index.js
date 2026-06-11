import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import App from './App';
import HospitalDashboard from './hospital-dashboard';
import reportWebVitals from './reportWebVitals';

const root = ReactDOM.createRoot(document.getElementById('root'));
const pathname = window.location.pathname.toLowerCase();
const isHospitalPath = pathname === '/hospital' || pathname.startsWith('/hospital/');
const DashboardView = isHospitalPath ? HospitalDashboard : App;

root.render(
  <React.StrictMode>
    <DashboardView />
  </React.StrictMode>
);

// If you want to start measuring performance in your app, pass a function
// to log results (for example: reportWebVitals(console.log))
// or send to an analytics endpoint. Learn more: https://bit.ly/CRA-vitals
reportWebVitals();
