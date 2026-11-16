import React, { useState } from 'react';
import { getUserFromToken, login, setAccessToken } from './api';
import { ThemeToggleButton, useTheme } from './ThemeContext.jsx';

export default function LoginView({ onLoginSuccess }) {
  const { isDark } = useTheme();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errors, setErrors] = useState({});
  const [toast, setToast] = useState(null);

  const validateForm = () => {
    const newErrors = {};
    if (!identifier.trim()) newErrors.identifier = 'Ingrese su RUT o correo institucional.';
    if (!password) newErrors.password = 'Ingrese su contraseña corporativa.';
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!validateForm()) return;
    setIsLoading(true);
    setToast(null);

    try {
      const { data } = await login(identifier.trim(), password);
      setAccessToken(data.access);
      if (onLoginSuccess) onLoginSuccess(getUserFromToken(data.access, data.user));
    } catch (error) {
      setToast({
        title: error.status === 401 ? 'Error de autenticación' : 'Error de conexión',
        message: error.message,
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div
      className={`min-h-screen w-full flex items-center justify-center p-4 relative font-sans select-none transition-colors ${
        isDark ? 'bg-[#0b1120] text-slate-100' : 'bg-slate-100 text-slate-900'
      }`}
    >
      <div className="fixed top-4 right-4 z-40">
        <ThemeToggleButton />
      </div>

      {toast && (
        <aside className="fixed top-16 left-4 right-4 sm:left-auto sm:top-6 sm:right-6 sm:max-w-sm z-50 bg-white border-l-4 border-red-500 rounded-lg shadow-2xl p-4 flex items-start space-x-3">
          <div className="flex-shrink-0 text-red-500 mt-0.5">
            <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
              <path
                fillRule="evenodd"
                d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z"
                clipRule="evenodd"
              />
            </svg>
          </div>
          <div className="flex-1">
            <h4 className="text-xs font-bold text-slate-900">{toast.title}</h4>
            <p className="text-xs text-slate-500 mt-0.5">{toast.message}</p>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-slate-600 ml-2 cursor-pointer"
            aria-label="Cerrar alerta"
          >
            ✕
          </button>
        </aside>
      )}

      <main
        className={`w-full max-w-[420px] rounded-2xl shadow-2xl p-6 sm:p-8 border transition-colors ${
          isDark
            ? 'bg-slate-900 border-slate-800'
            : 'bg-white border-slate-200'
        }`}
      >
        <header className="flex flex-col items-center mb-6">
          <div className="flex items-center space-x-2.5">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-amber-600 to-amber-500 flex items-center justify-center shadow-md shadow-amber-500/30 text-white keep-white font-bold">
              ▲
            </div>
            <h1
              className={`text-xl font-extrabold tracking-wide ${
                isDark ? 'text-white keep-white' : 'text-slate-800'
              }`}
            >
              SGP-MINERO
            </h1>
          </div>
          <p
            className={`text-xs font-medium mt-1.5 text-center ${
              isDark ? 'text-slate-400' : 'text-slate-500'
            }`}
          >
            Sistema de Gestión de Pasajes · Faena Cordillera
          </p>
        </header>

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <div>
            <label
              className={`block text-xs font-semibold mb-1.5 ${
                isDark ? 'text-slate-300' : 'text-slate-700'
              }`}
            >
              RUT o Correo Electrónico
            </label>
            <input
              type="text"
              disabled={isLoading}
              value={identifier}
              onChange={(e) => {
                setIdentifier(e.target.value);
                if (errors.identifier) setErrors({ ...errors, identifier: null });
              }}
              placeholder="12.345.678-9 o usuario@minera.cl"
              className={`w-full px-3 py-2.5 rounded-lg border text-sm font-medium focus:outline-none focus:ring-2 focus:ring-amber-500 ${
                isDark
                  ? 'bg-slate-950 border-slate-700 text-slate-100 placeholder-slate-500'
                  : 'bg-white border-slate-300 text-slate-800 placeholder-slate-400'
              }`}
            />
            {errors.identifier && (
              <p className="text-[11px] text-red-500 mt-1 font-medium">{errors.identifier}</p>
            )}
          </div>

          <div>
            <label
              className={`block text-xs font-semibold mb-1.5 ${
                isDark ? 'text-slate-300' : 'text-slate-700'
              }`}
            >
              Contraseña Corporativa
            </label>
            <div className="relative flex items-center">
              <input
                type={showPassword ? 'text' : 'password'}
                disabled={isLoading}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (errors.password) setErrors({ ...errors, password: null });
                }}
                placeholder="••••••••••••"
                className={`w-full px-3 py-2.5 pr-16 rounded-lg border text-sm font-medium focus:outline-none focus:ring-2 focus:ring-amber-500 ${
                  isDark
                    ? 'bg-slate-950 border-slate-700 text-slate-100 placeholder-slate-500'
                    : 'bg-white border-slate-300 text-slate-800 placeholder-slate-400'
                }`}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 text-slate-400 hover:text-amber-500 text-xs font-medium cursor-pointer"
              >
                {showPassword ? 'Ocultar' : 'Ver'}
              </button>
            </div>
            {errors.password && (
              <p className="text-[11px] text-red-500 mt-1 font-medium">{errors.password}</p>
            )}
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={isLoading}
              className="w-full py-2.5 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white keep-white font-semibold text-sm shadow-md transition-all disabled:opacity-60 cursor-pointer"
            >
              {isLoading ? 'Autenticando...' : 'Iniciar Sesión'}
            </button>
          </div>
        </form>

        <footer
          className={`mt-8 text-center border-t pt-4 ${
            isDark ? 'border-slate-800' : 'border-slate-100'
          }`}
        >
          <p className="text-[10px] tracking-wider font-semibold text-slate-400 uppercase">
            CUMPLIMIENTO LEY 19.628 · AES-128
          </p>
        </footer>
      </main>
    </div>
  );
}
