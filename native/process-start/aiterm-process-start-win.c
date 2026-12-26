// Prints the birth identity of each PID as .NET's StartTime.ToUniversalTime().Ticks, without starting PowerShell.
// Output: [{"pid":N,"start":"<ticks>"|null,"code":"EACCES"|"UNKNOWN"}] in argv order. `code` only when unreadable.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

#define FILETIME_TO_DOTNET_TICKS 504911232000000000ULL

// Own base-10 loop: msvcrt's printf does not format 64-bit integers reliably.
static const char *decimal(uint64_t v, char buf[21]) {
  char *p = buf + 20;
  *p = 0;
  do { *--p = (char)('0' + v % 10); v /= 10; } while (v);
  return p;
}

static void unreadable(unsigned long pid, DWORD error) {
  printf("{\"pid\":%lu,\"start\":null,\"code\":\"%s\"}", pid, error == ERROR_ACCESS_DENIED ? "EACCES" : "UNKNOWN");
}

static void row(unsigned long pid) {
  HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, (DWORD)pid);
  if (!h) {
    DWORD error = GetLastError();
    if (error == ERROR_INVALID_PARAMETER) printf("{\"pid\":%lu,\"start\":null}", pid);
    else unreadable(pid, error);
    return;
  }
  FILETIME create = {0, 0}, exited = {0, 0}, kernel, user;
  BOOL ok = GetProcessTimes(h, &create, &exited, &kernel, &user);
  DWORD error = ok ? 0 : GetLastError();
  CloseHandle(h);
  uint64_t ft64 = ((uint64_t)create.dwHighDateTime << 32) | (uint64_t)create.dwLowDateTime;
  char buf[21];
  if (!ok || !ft64) unreadable(pid, error);
  // An exited process whose handle is still held elsewhere is not a live process.
  else if (exited.dwLowDateTime || exited.dwHighDateTime) printf("{\"pid\":%lu,\"start\":null}", pid);
  else printf("{\"pid\":%lu,\"start\":\"%s\"}", pid, decimal(ft64 + FILETIME_TO_DOTNET_TICKS, buf));
}

int main(int argc, char **argv) {
  putchar('[');
  for (int i = 1; i < argc; i++) {
    char *end;
    unsigned long pid = strtoul(argv[i], &end, 10);
    if (*end || end == argv[i]) return 2;
    if (i > 1) putchar(',');
    row(pid);
  }
  putchar(']');
  return 0;
}
