import type { NextRequest } from 'next/server';
import { updateSession } from '@/lib/supabase/proxy';

export async function proxy(request: NextRequest) {
  return await updateSession(request);
}

export const config = {
  // Skip static files (the public site's CSS, JS and images)
  matcher: ['/((?!_next/static|_next/image|favicon.ico|assets/|.*\\.(?:css|js|svg|png|jpg|jpeg|gif|webp|ico)$).*)'],
};
