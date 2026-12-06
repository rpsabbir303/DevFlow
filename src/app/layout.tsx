import type { Metadata } from 'next'
import { ThemeProvider } from '@/components/theme-provider'
import { themeBootScript } from '@/lib/theme'
import './globals.css'

export const metadata: Metadata = {
  title: 'DevFlow',
  description: 'Development agency management',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
      </head>
      <body>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  )
}
