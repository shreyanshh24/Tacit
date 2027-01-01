import type { Metadata } from "next";
import { Geist, Geist_Mono, Marcellus } from "next/font/google";
import "./globals.css";
import { SourcesProvider } from "@/components/SourcesProvider";
import { SessionProvider } from "@/components/SessionProvider";
import Stone from "@/components/Stone";
import LoginGate from "@/components/LoginGate";
import { themeScript } from "@/lib/theme";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

const marcellus = Marcellus({ variable: "--font-marcellus", subsets: ["latin"], weight: "400" });

export const metadata: Metadata = {
  title: "Tacit — A company that never forgets",
  description: "Tacit remembers what your software team decided and why. Ask about it in Chat, and let four agents update Jira, test tickets and review code with it.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} ${marcellus.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-full">
        <Stone />
        <SessionProvider>
          <SourcesProvider>
            <LoginGate>{children}</LoginGate>
          </SourcesProvider>
        </SessionProvider>
      </body>
    </html>
  );
}
