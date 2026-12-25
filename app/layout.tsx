import Link from "next/link";
import type { Metadata } from "next";
import type { Viewport } from "next";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { GithubStarBadge } from "@/components/github-star-badge";
import { TopbarActions } from "@/components/topbar-actions";
import { UmamiAnalytics } from "@/components/umami-analytics";
import { ActiveVisitors } from "@/components/active-visitors";
import { VercountPageview } from "@/components/vercount-pageview";
import { GITHUB_REPO_URL } from "@/lib/github-stars";
import "./globals.css";

export const metadata: Metadata = {
  title: "LLM Bench Matrix",
  description: "LLM 多源评测汇总矩阵，支持热力图可视化、模型对比与图片导出等。聚合多个主流大模型评测基准数据，便捷直观比较各模型客观表现。",
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-snippet": -1
    }
  },
  icons: {
    icon: "/icon.svg",
    shortcut: "/icon.svg",
    apple: "/icon.svg"
  }
};

// Keep mobile browsers from using a wider virtual layout viewport than the device.
// This only adds the viewport contract; desktop rendering is unchanged.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover"
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" data-theme="dark">
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var p=location.pathname;if(p==='/'||p==='/scatter'||p==='/scatter/'){var s=fetch('/api/public/dashboard/stats');s.catch(function(){});window.__PRELOADED_FAST_STATS__=s;var d=fetch('/api/public/dashboard');d.catch(function(){});window.__PRELOADED_SNAPSHOT__=d;}}catch(e){}`
          }}
        />
      </head>
      <body>
        <header className="topbar">
          <div className="container topbar-inner">
            <div className="brand-group">
              <Link href="/" prefetch={false} className="brand" suppressHydrationWarning>
                LLM Bench Matrix
              </Link>
              <GithubStarBadge />
            </div>
            <TopbarActions />
          </div>
        </header>
        <main className="page">
          <div className="container">{children}</div>
        </main>

        <footer className="site-footnote" data-nosnippet>
          <div className="container">
            <div className="site-footnote-card">
              {process.env.NEXT_PUBLIC_VERCOUNT_SCRIPT_URL && <VercountPageview />}

              <ActiveVisitors />

              <span className="site-footnote-item">
                Crafted with <span className="footnote-heart">♥</span> by {" "}
                <a
                  className="site-footnote-link"
                  href={GITHUB_REPO_URL}
                  target="_blank"
                  rel="noreferrer"
                  suppressHydrationWarning
                >
                  sxjeru
                </a>
              </span>
            </div>
          </div>
        </footer>

        <Analytics />
        <SpeedInsights />
        <UmamiAnalytics />
      </body>
    </html>
  );
}
