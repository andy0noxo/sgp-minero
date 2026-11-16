import React, { useState } from 'react';
import { Link, useLocation, Outlet } from 'react-router-dom';
import { ThemeToggleButton } from './ThemeContext.jsx';

const MainLayout = ({ user, onLogout }) => {
  const [faena, setFaena] = useState('Faena Cordillera');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const location = useLocation();

  const navigationItems = [
    { id: '/dashboard', label: 'Panel de Control', icon: '📊', roles: ['Consultor'] },
    {
      id: '/carga',
      label: user?.role === 'Administrador' ? 'Mantenedor de Personas' : 'Carga Masiva (Excel)',
      icon: '📁',
      roles: ['Administrador', 'Cargador'],
    },
    { id: '/historial', label: 'Mis Cargas', icon: '🧾', roles: ['Cargador'] },
    { id: '/usuarios', label: 'Gestión de Usuarios', icon: '👥', roles: ['Administrador'] },
    { id: '/auditoria', label: 'Auditoría Operativa', icon: '🛡️', roles: ['Administrador'] },
  ];

  const filteredMenu = navigationItems.filter((item) => item.roles.includes(user?.role));

  const roleBadges = {
    Administrador: { label: 'Administrador', bg: 'bg-amber-500/10 text-amber-400 border-amber-500/30' },
    Cargador: { label: 'Cargador de Datos', bg: 'bg-blue-500/10 text-blue-400 border-blue-500/30' },
    Consultor: { label: 'Consultor / Auditor', bg: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30' },
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans">
      <header className="min-h-[4rem] bg-slate-900 border-b border-slate-800 px-3 sm:px-6 py-2 flex items-center justify-between gap-2 sticky top-0 z-30">
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            className="md:hidden inline-flex items-center justify-center p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
            aria-label={mobileMenuOpen ? 'Cerrar menú de navegación' : 'Abrir menú de navegación'}
            aria-expanded={mobileMenuOpen}
          >
            {mobileMenuOpen ? (
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            ) : (
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            )}
          </button>

          <div className="h-9 w-9 flex-shrink-0 rounded-lg bg-amber-600 flex items-center justify-center font-bold text-white keep-white shadow-md shadow-amber-900/30">
            ▲
          </div>
          <div className="min-w-0">
            <h1 className="text-sm font-bold tracking-tight text-white leading-none truncate">
              SGP-MINERO
            </h1>
            <span className="hidden sm:inline-block text-[11px] text-slate-400">
              Sistema de Gestión de Pasajes
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-4 flex-shrink-0">
          {/* Selector de Faena (Escritorio/Tablet) */}
          <div className="hidden sm:flex items-center space-x-2 bg-slate-800/80 px-2.5 py-1.5 rounded-lg border border-slate-700">
            <span className="text-xs text-slate-400 font-medium">Faena:</span>
            <select
              value={faena}
              onChange={(e) => setFaena(e.target.value)}
              className="bg-transparent text-xs font-semibold text-amber-400 focus:outline-none cursor-pointer"
            >
              <option value="" className="bg-slate-900 text-white">Todas</option>
              <option value="Faena Cordillera" className="bg-slate-900 text-white">Faena Cordillera</option>
              <option value="Faena Norte" className="bg-slate-900 text-white">Faena Norte</option>
              <option value="Faena Central" className="bg-slate-900 text-white">Faena Central</option>
            </select>
          </div>

          <ThemeToggleButton />

          <div className="flex items-center gap-2 sm:gap-3 sm:border-l sm:border-slate-800 sm:pl-4">
            <div className="hidden md:block text-right">
              <div className="text-xs font-semibold text-slate-200 max-w-[180px] truncate">
                {user?.name || user?.email_corporativo || user?.rut}
              </div>
              <span className={`inline-block text-[10px] px-2 py-0.5 rounded-full border ${roleBadges[user?.role]?.bg}`}>
                {roleBadges[user?.role]?.label}
              </span>
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="px-2.5 py-1.5 text-slate-300 hover:text-rose-400 bg-slate-800/70 hover:bg-slate-800 border border-slate-700 rounded-lg transition-colors text-xs font-medium cursor-pointer"
              title="Cerrar Sesión"
            >
              Salir
            </button>
          </div>
        </div>
      </header>

      <div className="flex flex-1 relative min-w-0">
        {/* Backdrop móvil cuando el drawer está abierto */}
        {mobileMenuOpen && (
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-xs z-30 md:hidden"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
        )}

        <aside
          className={`fixed inset-y-0 left-0 z-40 w-64 bg-slate-900 border-r border-slate-800 p-4 pt-20 md:pt-4 flex flex-col justify-between transform transition-transform duration-200 ease-in-out md:static md:translate-x-0 md:bg-slate-900/60 ${
            mobileMenuOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full'
          }`}
        >
          <div className="space-y-4 overflow-y-auto">
            {/* Tarjeta de usuario y selector de Faena en menú móvil */}
            <div className="md:hidden p-3 bg-slate-950/60 rounded-lg border border-slate-800 space-y-2.5">
              <div>
                <p className="text-xs font-semibold text-slate-200 truncate">
                  {user?.name || user?.email_corporativo || user?.rut}
                </p>
                <span className={`inline-block mt-1 text-[10px] px-2 py-0.5 rounded-full border ${roleBadges[user?.role]?.bg}`}>
                  {roleBadges[user?.role]?.label}
                </span>
              </div>
              <div className="sm:hidden flex items-center justify-between gap-2 pt-2 border-t border-slate-800">
                <span className="text-[11px] text-slate-400 font-medium">Faena:</span>
                <select
                  value={faena}
                  onChange={(e) => setFaena(e.target.value)}
                  className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs font-semibold text-amber-400 focus:outline-none"
                >
                  <option value="">Todas</option>
                  <option value="Faena Cordillera">Faena Cordillera</option>
                  <option value="Faena Norte">Faena Norte</option>
                  <option value="Faena Central">Faena Central</option>
                </select>
              </div>
            </div>

            <nav className="space-y-1">
              <p className="px-3 pb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Navegación Operativa
              </p>
              {filteredMenu.map((item) => {
                const isActive = location.pathname.startsWith(item.id);
                return (
                  <Link
                    key={item.id}
                    to={item.id}
                    onClick={() => setMobileMenuOpen(false)}
                    className={`w-full flex items-center space-x-3 px-3 py-2.5 rounded-lg text-xs font-medium transition-all ${
                      isActive
                        ? 'bg-amber-600 text-white keep-white shadow-md shadow-amber-900/20'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                    }`}
                  >
                    <span>{item.icon}</span>
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="p-3 bg-slate-950/60 rounded-lg border border-slate-800/80 text-[10px] text-slate-400 space-y-1 mt-4">
            <p className="font-semibold text-slate-300">CUMPLIMIENTO NORMATIVO</p>
            <p>Ley 19.628 · AES-128</p>
            <p className="text-slate-500 pt-1">Build v1.0.0 · Producción</p>
          </div>
        </aside>

        <main className="flex-1 min-w-0 bg-slate-950 p-3 sm:p-6 md:p-8 overflow-y-auto overflow-x-hidden">
          {/* Aquí React Router inyecta la vista correcta */}
          <Outlet context={{ faena }} />
        </main>
      </div>
    </div>
  );
};

export default MainLayout;
