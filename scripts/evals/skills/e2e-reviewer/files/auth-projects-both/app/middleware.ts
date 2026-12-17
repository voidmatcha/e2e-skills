import { NextResponse, type NextRequest } from 'next/server';

const PROTECTED = ['/settings', '/reports'];

export function middleware(request: NextRequest) {
  const signedIn = request.cookies.has('session');
  if (!signedIn && PROTECTED.some(prefix => request.nextUrl.pathname.startsWith(prefix))) {
    return NextResponse.redirect(new URL('/login', request.url));
  }
  return NextResponse.next();
}
