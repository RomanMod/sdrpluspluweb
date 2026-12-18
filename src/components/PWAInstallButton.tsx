import React, { useState } from 'react';
import { CheckCircle2, Download, ExternalLink, Info, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  inMenu?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ inMenu = false }) => {
  const { isInstallable, isInstalled, isIOS, isInIframe, swReady, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    if (!inMenu) return null;
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-xs font-medium">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>Установлено как приложение</span>
      </span>
    );
  }

  const handleClick = () => {
    if (isInstallable) {
      void install();
    } else {
      setShowGuide(true);
    }
  };

  const isDevHost =
    typeof window !== 'undefined' && window.location.hostname.startsWith('ais-dev-');

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        title={
          isInstallable
            ? 'Установить SDR++ на устройство как оффлайн-приложение (PWA)'
            : 'Как установить SDR++ на главный экран и запускать оффлайн'
        }
        className={`flex items-center gap-1.5 px-3 py-1.5 rounded border text-xs font-medium transition-colors shrink-0 ${
          isInstallable
            ? 'border-sky-500/80 bg-sky-600/30 hover:bg-sky-600/45 text-sky-200'
            : 'border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] text-[var(--sdr-text)]'
        }`}
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span>{inMenu ? 'Установить приложение (PWA)' : 'Установить'}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/65 p-4"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="w-full max-w-sm rounded border border-[var(--sdr-border)] bg-[var(--sdr-window-bg)] p-4 shadow-xl text-[var(--sdr-text)]">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-1.5">
                <Download className="w-4 h-4 text-sky-400" />
                <h3 className="text-sm font-semibold">Установка SDR++ (PWA)</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="p-1 rounded hover:bg-[var(--sdr-button-hover)] text-[var(--sdr-text-disabled)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mb-3 space-y-1 rounded border border-[var(--sdr-border)] bg-black/25 p-2.5 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="text-[var(--sdr-text-disabled)]">Отдельная вкладка:</span>
                <span className={isInIframe ? 'text-amber-400' : 'text-emerald-400 font-medium'}>
                  {isInIframe ? 'Нет (внутри Preview)' : 'Да'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--sdr-text-disabled)]">Service Worker (оффлайн):</span>
                <span className={swReady ? 'text-emerald-400 font-medium' : 'text-amber-400'}>
                  {swReady ? 'Активен' : 'Ожидание / dev-режим'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--sdr-text-disabled)]">Авто-кнопка Chrome:</span>
                <span className={isInstallable ? 'text-emerald-400 font-medium' : 'text-slate-300'}>
                  {isInstallable ? 'Готова' : 'Через меню браузера'}
                </span>
              </div>
            </div>

            {isIOS ? (
              <p className="text-xs text-[var(--sdr-text-disabled)] leading-relaxed">
                1. Откройте сайт в Safari (не внутри редактора).
                <br />
                2. Нажмите <strong className="text-[var(--sdr-text)]">Поделиться</strong> внизу экрана.
                <br />
                3. Выберите <strong className="text-[var(--sdr-text)]">На экран «Домой»</strong>.
              </p>
            ) : isInIframe ? (
              <div className="space-y-2 text-xs text-[var(--sdr-text-disabled)] leading-relaxed">
                <p>
                  Внутри окна Preview браузер блокирует установку PWA. Откройте приложение в{' '}
                  <strong className="text-[var(--sdr-text)]">отдельной вкладке Chrome</strong> (иконка
                  разворота в правом верхнем углу Preview или кнопка Share).
                </p>
                <a
                  href={window.location.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-sky-600/30 border border-sky-500/70 text-sky-200 hover:bg-sky-600/45 font-medium"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Открыть в отдельной вкладке
                </a>
              </div>
            ) : (
              <div className="space-y-2 text-xs text-[var(--sdr-text-disabled)] leading-relaxed">
                <p>
                  1. Нажмите в Chrome меню <strong className="text-[var(--sdr-text)]">⋮</strong>{' '}
                  (три точки справа сверху).
                  <br />
                  2. Выберите{' '}
                  <strong className="text-[var(--sdr-text)]">«Добавить на главный экран»</strong>{' '}
                  (или <strong className="text-[var(--sdr-text)]">«Установить приложение»</strong>).
                </p>
                {isDevHost && (
                  <div className="flex items-start gap-1.5 rounded border border-amber-500/50 bg-amber-500/10 p-2 text-[11px] text-amber-200">
                    <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                    <span>
                      Сейчас открыта <strong className="text-white">dev-ссылка</strong> разработки
                      (она работает через сервер разработки и требует входа). Для полного{' '}
                      <strong className="text-white">офлайн-режима без интернета</strong> откройте
                      опубликованную/расшаренную ссылку (<code className="text-amber-300">Share / Publish</code>)
                      и установите иконку с неё.
                    </span>
                  </div>
                )}
                {!isDevHost && swReady && (
                  <div className="flex items-center gap-1.5 text-[11px] text-emerald-400">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Офлайн-кэш загружен — после установки работает без интернета.</span>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-4 w-full py-1.5 rounded border border-[var(--sdr-border)] bg-[var(--sdr-button)] hover:bg-[var(--sdr-button-hover)] text-xs font-medium"
            >
              Понятно
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  const [dismissed, setDismissed] = useState(false);

  if (isOnline || dismissed) return null;

  return (
    <div className="fixed bottom-3 left-3 z-40 flex items-center gap-2 rounded border border-amber-500/70 bg-amber-950/90 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 shadow-lg backdrop-blur-sm">
      <WifiOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
      <span>Офлайн · работает локальный кэш и WebUSB</span>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        title="Скрыть уведомление"
        className="ml-1 p-0.5 rounded hover:bg-amber-800/60 text-amber-300"
      >
        <X className="w-3 h-3" />
      </button>
    </div>
  );
};
