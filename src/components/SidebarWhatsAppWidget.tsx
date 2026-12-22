import React, { useMemo, useRef, useState } from 'react';
import { MessageCircle, Send } from 'lucide-react';
import promotorImg from '../assets/images/promotor_ris_clean_navy_1797961436068.jpg';
import { BRAND_LOGOS } from '../types';

const WHATSAPP_NUMBER = '51912991665';
const WHATSAPP_DISPLAY = '+51 912 991 665';
const DEFAULT_GREETING = 'Hola, tengo una consulta sobre el Curso de Vida Adulto.';

interface SidebarWhatsAppWidgetProps {
  collapsed?: boolean;
}

export const SidebarWhatsAppWidget: React.FC<SidebarWhatsAppWidgetProps> = ({
  collapsed = false,
}) => {
  const [message, setMessage] = useState('');
  const [sentNotice, setSentNotice] = useState(false);
  const sendLinkRef = useRef<HTMLAnchorElement>(null);

  const waHref = useMemo(() => {
    const trimmed = message.trim();
    const text = trimmed || DEFAULT_GREETING;
    return `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(text)}`;
  }, [message]);

  const handleAfterSend = () => {
    setSentNotice(true);
    setTimeout(() => {
      setMessage('');
    }, 120);
    setTimeout(() => {
      setSentNotice(false);
    }, 2600);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendLinkRef.current?.click();
    }
  };

  if (collapsed) {
    return (
      <div className="px-3 pb-2.5 flex justify-center shrink-0">
        <a
          href={waHref}
          target="_blank"
          rel="noopener noreferrer"
          title={`Consultas por WhatsApp · Curso de Vida Adulto (${WHATSAPP_DISPLAY})`}
          aria-label="Consultas por WhatsApp"
          className="w-10 h-10 rounded-full bg-[#128C7E] hover:bg-[#0F766E] text-white flex items-center justify-center shadow-lg border border-emerald-300/30 transition-transform hover:scale-105"
        >
          <MessageCircle className="w-4.5 h-4.5" />
        </a>
      </div>
    );
  }

  return (
    <div className="px-3 pb-2 pt-0.5 shrink-0 select-text">
      {/* Compact male health worker with midnight navy vest (azul noche) & lighter skin tone */}
      <div className="relative rounded-t-2xl overflow-hidden bg-[#0E263D] h-[116px] flex items-start justify-center">
        <div className="relative w-full aspect-[4/3] -mt-[8px] shrink-0">
          <img
            src={promotorImg}
            alt="Promotor de la Red Integrada de Salud San Ignacio"
            className="w-full h-full object-cover pointer-events-none"
          />
          {/* Official RIS San Ignacio emblem reduced 20% cleanly over left chest pocket */}
          <img
            src={BRAND_LOGOS.ris}
            alt="Logotipo Red Integrada de Salud San Ignacio"
            className="absolute left-[60.8%] top-[53.5%] -translate-x-1/2 -translate-y-1/2 w-[8.6%] aspect-square rounded-full object-contain bg-white shadow-xs pointer-events-none"
          />
        </div>
        <div
          className="absolute inset-x-0 bottom-0 h-4 bg-gradient-to-t from-[#0E263D] to-transparent pointer-events-none"
          aria-hidden="true"
        />
      </div>

      {/* Compact interactive tablet screen positioned neatly below portrait to avoid sidebar scrollbar */}
      <div className="relative z-10 -mt-2 rounded-[14px] bg-[#0F172A] border-[2.5px] border-[#334155] p-[2.5px] shadow-[0_8px_18px_rgba(0,0,0,0.42)]">
        <div className="flex justify-center pb-[1.5px]">
          <span className="w-1 h-1 rounded-full bg-[#475569]" aria-hidden="true" />
        </div>

        <div className="rounded-[10px] overflow-hidden bg-[#EFEAE2] text-[#102A43]">
          <div className="bg-[#075E54] text-white px-2 py-1 flex items-center gap-1.5">
            <img
              src={BRAND_LOGOS.ris}
              alt="Red Integrada de Salud San Ignacio"
              className="w-6 h-6 rounded-full bg-white object-contain p-[1px] shrink-0 border border-white/60"
            />
            <div className="min-w-0 leading-tight">
              <p className="text-[10.5px] font-bold truncate">Curso de Vida Adulto</p>
              <p className="text-[8.5px] text-emerald-100 flex items-center gap-1 truncate">
                <span className="w-1.5 h-1.5 rounded-full bg-[#4ADE80] shrink-0" aria-hidden="true" />
                <span>RIS San Ignacio · WhatsApp</span>
              </p>
            </div>
          </div>

          <div className="px-2 py-1.5 space-y-1">
            <div className="bg-white rounded-md rounded-tl-none px-1.5 py-1 shadow-2xs border border-black/5">
              <p className="text-[9px] leading-snug text-[#1E293B]">
                Escribe tu consulta y la recibiré en WhatsApp.
              </p>
            </div>

            <div className="flex items-end gap-1">
              <textarea
                rows={2}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Escribe tu consulta..."
                aria-label="Escribe tu consulta para WhatsApp"
                className="flex-1 min-w-0 bg-white rounded-lg px-2 py-1 text-[10px] leading-tight text-[#102A43] placeholder:text-slate-400 border border-slate-200 focus:outline-none focus:ring-1 focus:ring-[#128C7E] resize-none"
              />
              <a
                ref={sendLinkRef}
                href={waHref}
                target="_blank"
                rel="noopener noreferrer"
                onClick={handleAfterSend}
                title={`Enviar consulta por WhatsApp a ${WHATSAPP_DISPLAY}`}
                aria-label="Enviar consulta por WhatsApp"
                className="w-7 h-7 rounded-full bg-[#128C7E] hover:bg-[#0B6B5F] text-white flex items-center justify-center shrink-0 shadow-sm transition-colors cursor-pointer"
              >
                <Send className="w-3 h-3" />
              </a>
            </div>

            <div className="flex items-center justify-between text-[8px] text-slate-600 px-0.5">
              <span className="font-mono-tabular font-semibold">{WHATSAPP_DISPLAY}</span>
              <span className="text-[#075E54] font-bold">
                {sentNotice ? 'Abriendo WhatsApp...' : 'Enter para enviar'}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
