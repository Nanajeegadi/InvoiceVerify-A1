import React from 'react';
import { NavLink } from 'react-router-dom';
import {
  LayoutDashboard,
  UploadCloud,
  FileSearch,
  History,
  ShieldAlert,
  CheckSquare,
  X,
} from 'lucide-react';
import logo from '../assets/logo.svg';

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/upload', label: 'Upload Invoice', icon: UploadCloud },
  { to: '/review', label: 'Invoice Review', icon: FileSearch },
  { to: '/history', label: 'Invoice History', icon: History },
  { to: '/verification', label: 'Verification', icon: ShieldAlert },
  { to: '/approvals', label: 'Approval Management', icon: CheckSquare },
];

export default function Sidebar({ open, onClose, health, online }) {
  const aiConfigured = Boolean(health?.ai?.configured);

  return (
    <>
      <div
        className={`sidebar-overlay ${open ? 'open' : ''}`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="sidebar-brand">
          <img src={logo} alt="AI Invoice Verification Logo" />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="brand-title">InvoiceVerify AI</div>
            <div className="brand-subtitle">City Council AP</div>
          </div>
          {open && (
            <button
              type="button"
              className="btn-ghost"
              onClick={onClose}
              style={{ color: '#cbd5e1', padding: 4, border: 'none', cursor: 'pointer' }}
              aria-label="Close navigation"
            >
              <X size={18} />
            </button>
          )}
        </div>

        <nav className="sidebar-nav" aria-label="Main navigation">
          <div className="nav-section-label">Workspace</div>
          {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              onClick={onClose}
              className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
            >
              <Icon size={18} />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="system-pill">
            <span className={`status-dot ${online ? 'online' : 'offline'}`} />
            <span>{online ? 'API & SQLite Connected' : 'Backend Disconnected'}</span>
          </div>
          <div className="system-pill" style={{ marginBottom: 0 }}>
            <span
              className={`status-dot ${
                !online ? 'offline' : aiConfigured ? 'online' : 'warn'
              }`}
            />
            <span>
              {!online
                ? 'Gemini Status Unknown'
                : aiConfigured
                  ? 'Gemini AI Ready'
                  : 'Gemini Key Not Set'}
            </span>
          </div>
        </div>
      </aside>
    </>
  );
}
