"use client";

import { Activity, Bell, ChevronRight, Database, Globe, HeartPulse, Shield, Camera, ClipboardList, Cpu } from "lucide-react";
import { useLanguage } from "../LanguageProvider";

export const settingsSections = [
  { id: "general", label: ["Allgemein", "General"], detail: ["Sprache, Uhrzeit & Erkennung", "Language, time & detection"], icon: Globe },
  { id: "notifications", label: ["Benachrichtigungen", "Notifications"], detail: ["Push, ntfy & Telegram", "Push, ntfy & Telegram"], icon: Bell },
  { id: "security", label: ["Sicherheit", "Security"], detail: ["Zugriff & Sitzung", "Access & session"], icon: Shield },
  { id: "backup", label: ["Backup", "Backup"], detail: ["Sichern & wiederherstellen", "Back up & restore"], icon: Database },
  { id: "cameras", label: ["Kamerastatus", "Camera status"], detail: ["Aufnahme- & Speichernachweise", "Recording & storage evidence"], icon: Camera },
  { id: "incidents", label: ["Aufnahmeprotokoll", "Recording log"], detail: ["Störungen & Wiederherstellung", "Incidents & recovery"], icon: ClipboardList },
  { id: "decisions", label: ["Bewegungsdiagnose", "Motion diagnostics"], detail: ["Erkennungen & verworfene Ereignisse", "Detections & rejected events"], icon: Activity },
  { id: "resources", label: ["CPU & RAM", "CPU & RAM"], detail: ["Auslastung nach Aufgaben", "Resource usage by task"], icon: Cpu },
  { id: "health", label: ["System- & Kameragesundheit", "System & camera health"], detail: ["Streams & Verbindungsqualität", "Streams & connection quality"], icon: HeartPulse },
] as const;

export type SettingsSection = typeof settingsSections[number]["id"];

export function SettingsNavigation({ active, onSelect }: { active: SettingsSection; onSelect: (section: SettingsSection) => void }) {
  const { t } = useLanguage();
  return <aside className="min-w-0 lg:sticky lg:top-24">
    <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-3 lg:max-h-[calc(100dvh-7rem)] lg:overflow-y-auto lg:overscroll-contain lg:p-4">
      <label htmlFor="settings-section" className="mb-2 block text-xs font-semibold uppercase tracking-wider text-slate-400 lg:hidden">{t("Bereich wählen", "Choose section")}</label>
      <select id="settings-section" aria-label={t("Einstellungsbereich", "Settings section")} value={active} onChange={event => onSelect(event.target.value as SettingsSection)} className="min-h-12 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 text-sm text-slate-100 lg:hidden">
        {settingsSections.map(section => <option key={section.id} value={section.id}>{t(section.label[0], section.label[1])}</option>)}
      </select>
      <nav aria-label={t("Einstellungsmenü", "Settings menu")} className="hidden space-y-1.5 lg:block">
        <p className="px-3 pb-3 pt-1 text-[10px] font-semibold uppercase tracking-[0.2em] text-slate-500">{t("Verwaltung & Diagnose", "Management & diagnostics")}</p>
        {settingsSections.map(section => {
          const Icon = section.icon;
          const selected = active === section.id;
          return <a key={section.id} href={`#${section.id}`} aria-current={selected ? "page" : undefined} onClick={() => onSelect(section.id)} className={`group flex min-h-16 items-center gap-3 rounded-xl border px-3 py-3 transition-colors ${selected ? "border-indigo-500/35 bg-indigo-500/15 text-indigo-200" : "border-transparent text-slate-400 hover:border-slate-700 hover:bg-slate-800/60 hover:text-slate-100"}`}>
            <Icon className={`h-5 w-5 shrink-0 ${selected ? "text-indigo-400" : "text-slate-500 group-hover:text-slate-300"}`} />
            <span className="min-w-0 flex-1"><span className="block text-sm font-semibold leading-snug">{t(section.label[0], section.label[1])}</span><span className="mt-1 block text-[11px] leading-snug text-slate-500">{t(section.detail[0], section.detail[1])}</span></span>
            {selected && <ChevronRight className="h-4 w-4 shrink-0" />}
          </a>;
        })}
      </nav>
    </div>
  </aside>;
}
