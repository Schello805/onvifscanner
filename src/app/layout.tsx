import type { Metadata, Viewport } from "next";
import Link from "next/link";
import "./globals.css";
import pkg from "../../package.json";
import { VersionStatus } from "./VersionStatus";
import { SplashScreen } from "@/components/SplashScreen";
import { ConnectionWatcher } from "@/components/ConnectionWatcher";
import { PullToRefresh } from "@/components/PullToRefresh";
import { ToastProvider } from "@/components/ToastProvider";
import { LanguageProvider } from "@/components/LanguageProvider";
import { AuthGate } from "@/components/AuthGate";
import { Navigation } from "@/components/Navigation";
import { SystemStatus } from "@/components/SystemStatus";

export const metadata: Metadata = {
  title: "ONVIFscanner NVR",
  description: "Lokale Kameraüberwachung, Aufzeichnung und ONVIF/RTSP-Erkennung.",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    title: "ONVIFscanner NVR",
    statusBarStyle: "black-translucent"
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#020617",
};

const repoUrl =
  process.env.NEXT_PUBLIC_REPO_URL ?? "https://github.com/Schello805/onvifscanner";

function Footer() {
  return (
    <footer className="border-t border-slate-800/80 py-8 text-sm text-slate-300 pb-28 md:pb-10 bg-slate-950/40">
      <div className="mx-auto flex w-full max-w-none flex-col gap-4 px-4 sm:w-[94%] sm:flex-row sm:items-center sm:justify-between sm:px-5 lg:w-[90%]">
        <div className="flex flex-col gap-1">
          <div className="font-semibold text-slate-200 flex items-center gap-2">
            <span>ONVIFscanner NVR</span>
            <VersionStatus currentVersion={pkg.version} />
          </div>
          <div className="text-xs text-slate-400">
            Lokale Kameraüberwachung, Erkennung und NVR-Aufzeichnung.
          </div>
          <SystemStatus />
        </div>
        <nav className="hidden flex-wrap items-center gap-x-5 gap-y-2 text-xs md:flex">
          <Link href="/" className="text-slate-400 hover:text-white transition-colors">
            Scanner
          </Link>
          <Link href="/monitore" className="text-slate-400 hover:text-white transition-colors">
            Monitore
          </Link>
          <Link href="/wiedergabe" className="text-slate-400 hover:text-white transition-colors">
            Wiedergabe
          </Link>
          <Link href="/nvr/storage" className="text-slate-400 hover:text-white transition-colors">
            Speicher
          </Link>
          <Link href="/einstellungen" className="text-slate-400 hover:text-white transition-colors">
            Einstellungen
          </Link>
          <a
            className="text-slate-400 hover:text-white transition-colors"
            href={repoUrl}
            target="_blank"
            rel="noreferrer"
          >
            GitHub
          </a>
        </nav>
      </div>
    </footer>
  );
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="de" data-theme="dracula" className="bg-slate-950 text-slate-100 overflow-x-hidden max-w-full">
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){var k="onvif_chunk_reload";window.addEventListener("error",function(e){var t=e&&e.target;if(t&&t.tagName==="SCRIPT"&&typeof t.src==="string"&&t.src.indexOf("/_next/static/")!==-1){try{var last=Number(sessionStorage.getItem(k)||0);if(Date.now()-last<15000)return;sessionStorage.setItem(k,String(Date.now()));}catch(_){}setTimeout(function(){window.location.reload();},2500);}},true);})();`,
          }}
        />
      </head>
      <body className="bg-slate-950 text-slate-200 min-h-screen overflow-x-hidden max-w-full">
        <LanguageProvider>
          <ToastProvider>
            <AuthGate>
              <SplashScreen />
              <ConnectionWatcher />
              <PullToRefresh>
                <div className="min-h-screen flex flex-col overflow-x-hidden w-full max-w-full">
                  <Navigation repoUrl={repoUrl} />
                  <main className="mx-auto flex-1 w-full max-w-none px-2 pt-2 pb-24 sm:w-[94%] sm:px-5 sm:pt-3.5 sm:pb-8 lg:w-[90%] lg:pt-4 overflow-x-hidden">
                    {children}
                  </main>
                  <Footer />
                </div>
              </PullToRefresh>
            </AuthGate>
          </ToastProvider>
        </LanguageProvider>
      </body>
    </html>
  );
}
