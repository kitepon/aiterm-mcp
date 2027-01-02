// Reads processes without starting PowerShell.
// `pid...`: birth identity as .NET's StartTime.ToUniversalTime().Ticks, in argv order:
//   [{"pid":N,"start":"<ticks>"|null,"code":"EACCES"|"UNKNOWN"}], `code` only when unreadable.
// `--table`: [{"pid","parent_pid","executable","started_identity","command","cpu_seconds"}] of every process with a
//   readable command line and birth.
// `--identities pid...`: [{"pid","started_identity"|null}], absent pids left out.
// Non-ASCII is written as \uXXXX, so the output is plain ASCII.
// `--foreground`: [{"pid","parent_pid","create","name"}] of every live process from the system list alone (no OpenProcess, so
//   elevated and other users' processes are included); `create` is the FILETIME in decimal, `name` the image name.
// `--dacl-apply` / `--dacl-verify`: owner-only DACL of the path in AITERMMCP_ACL_PATH (AITERMMCP_ACL_KIND "file" or "directory").
//   Exit 0: the current user owns it and one explicit ACE grants that user full control. Exit 9: it does not. Exit 1: a Win32 call failed.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <aclapi.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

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

// SYSTEM_PROCESS_INFORMATION (winternl.h hides the times). It needs no handle, so it also covers processes of other users.
typedef struct {
  ULONG next, threads;
  LARGE_INTEGER reserved[3], create, user, kernel;
  USHORT name_length, name_maximum;
  WCHAR *name;
  LONG priority;
  HANDLE pid, parent;
} PROCESS_ROW;
typedef LONG(WINAPI *QUERY_SYSTEM)(ULONG, void *, ULONG, ULONG *);
typedef LONG(WINAPI *QUERY_PROCESS)(HANDLE, ULONG, void *, ULONG, ULONG *);

static void ntdll(const char *name, void *out) {
  FARPROC f = GetProcAddress(GetModuleHandleA("ntdll.dll"), name);
  if (!f) exit(1);
  memcpy(out, &f, sizeof f);
}

static unsigned char *processes(void) {
  QUERY_SYSTEM query;
  ntdll("NtQuerySystemInformation", &query);
  ULONG size = 1 << 20, need = 0;
  for (;;) {
    unsigned char *buf = malloc(size);
    if (!buf) exit(1);
    LONG status = query(5, buf, size, &need);
    if (status >= 0) return buf;
    free(buf);
    if (status != (LONG)0xC0000004) exit(1); // not STATUS_INFO_LENGTH_MISMATCH
    size = (need > size ? need : size) + (1 << 16);
  }
}

static void json_string(const WCHAR *s, size_t n) {
  putchar('"');
  for (size_t i = 0; i < n; i++) {
    unsigned c = s[i];
    if (c >= 0xD800 && c <= 0xDFFF) {
      // A lone surrogate becomes U+FFFD, as PowerShell's UTF-8 output made it.
      if (c < 0xDC00 && i + 1 < n && s[i + 1] >= 0xDC00 && s[i + 1] <= 0xDFFF) {
        printf("\\u%04x\\u%04x", c, (unsigned)s[i + 1]);
        i++;
      } else printf("\\ufffd");
    } else if (c == '"' || c == '\\') printf("\\%c", (char)c);
    else if (c < 0x20 || c >= 0x7f) printf("\\u%04x", c);
    else putchar((int)c);
  }
  putchar('"');
}

// The millisecond ISO text of Date.toISOString(); 0 = the birth is unknown.
static void started_identity(LARGE_INTEGER create) {
  FILETIME ft = {create.LowPart, (DWORD)create.HighPart};
  SYSTEMTIME t;
  if (!create.QuadPart || !FileTimeToSystemTime(&ft, &t)) printf("null");
  else printf("\"%04u-%02u-%02uT%02u:%02u:%02u.%03uZ\"", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, t.wMilliseconds);
}

static int table_row(const PROCESS_ROW *p, const char *separator) {
  static union { struct { USHORT length, maximum; WCHAR *text; } string; unsigned char bytes[70000]; } command;
  static WCHAR image[32768];
  static QUERY_PROCESS query;
  if (!query) ntdll("NtQueryInformationProcess", &query);
  DWORD pid = (DWORD)(uintptr_t)p->pid;
  if (!p->create.QuadPart) return 0;
  HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!h) return 0;
  ULONG need = 0;
  int readable = query(h, 60, &command, sizeof command, &need) >= 0 && command.string.length; // ProcessCommandLineInformation
  DWORD length = sizeof image / sizeof *image;
  if (readable && !QueryFullProcessImageNameW(h, 0, image, &length)) length = 0;
  CloseHandle(h);
  if (!readable) return 0;
  printf("%s{\"pid\":%lu,\"parent_pid\":%lu,\"executable\":", separator, pid, (DWORD)(uintptr_t)p->parent);
  json_string(image, length);
  printf(",\"started_identity\":");
  started_identity(p->create);
  printf(",\"command\":");
  json_string(command.string.text, command.string.length / sizeof(WCHAR));
  uint64_t cpu = (uint64_t)p->kernel.QuadPart + (uint64_t)p->user.QuadPart;
  char buf[21];
  printf(",\"cpu_seconds\":%s.%07lu}", decimal(cpu / 10000000, buf), (unsigned long)(cpu % 10000000));
  return 1;
}

// A NULL pid list means the whole table.
static int from_table(int count, char **pids) {
  const unsigned char *buf = processes();
  const char *separator = "";
  putchar('[');
  for (int i = 0; i < (pids ? count : 1); i++) {
    unsigned long wanted = 0;
    if (pids) {
      char *end;
      wanted = strtoul(pids[i], &end, 10);
      if (*end || end == pids[i]) return 2;
    }
    for (const unsigned char *at = buf;;) {
      const PROCESS_ROW *p = (const PROCESS_ROW *)at;
      // No thread left: the process has exited and only a handle keeps its entry.
      if (p->threads && !pids) {
        if (table_row(p, separator)) separator = ",";
      } else if (p->threads && (DWORD)(uintptr_t)p->pid == wanted) {
        printf("%s{\"pid\":%lu,\"started_identity\":", separator, wanted);
        started_identity(p->create);
        putchar('}');
        separator = ",";
        break;
      }
      if (!p->next) break;
      at += p->next;
    }
  }
  putchar(']');
  return fflush(stdout) || ferror(stdout) ? 1 : 0;
}

static int foreground(void) {
  const unsigned char *buf = processes();
  const char *separator = "";
  putchar('[');
  for (const unsigned char *at = buf;;) {
    const PROCESS_ROW *p = (const PROCESS_ROW *)at;
    if (p->threads && p->create.QuadPart) {
      char number[21];
      printf("%s{\"pid\":%lu,\"parent_pid\":%lu,\"create\":\"%s\",\"name\":", separator,
        (DWORD)(uintptr_t)p->pid, (DWORD)(uintptr_t)p->parent, decimal((uint64_t)p->create.QuadPart, number));
      json_string(p->name, p->name ? p->name_length / sizeof(WCHAR) : 0);
      putchar('}');
      separator = ",";
    }
    if (!p->next) break;
    at += p->next;
  }
  putchar(']');
  return fflush(stdout) || ferror(stdout) ? 1 : 0;
}

static int dacl_failed(const char *call, DWORD error) {
  fprintf(stderr, "%s failed: %lu\n", call, error);
  return 1;
}

// The same rules as the PowerShell scripts this replaced: a cold pwsh start per file lost error records on a busy computer.
static int dacl(int apply) {
  static WCHAR path[32768];
  WCHAR kind[16] = {0};
  DWORD length = GetEnvironmentVariableW(L"AITERMMCP_ACL_PATH", path, 32768);
  if (!length || length >= 32768) return dacl_failed("AITERMMCP_ACL_PATH", ERROR_ENVVAR_NOT_FOUND);
  GetEnvironmentVariableW(L"AITERMMCP_ACL_KIND", kind, 16);
  HANDLE token;
  static union { TOKEN_USER user; unsigned char bytes[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE]; } self;
  DWORD need = 0;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return dacl_failed("OpenProcessToken", GetLastError());
  if (!GetTokenInformation(token, TokenUser, &self, sizeof self, &need)) return dacl_failed("GetTokenInformation", GetLastError());
  PSID sid = self.user.User.Sid;
  DWORD error;
  if (apply) {
    static union { ACL acl; unsigned char bytes[sizeof(ACL) + sizeof(ACCESS_ALLOWED_ACE) + SECURITY_MAX_SID_SIZE]; } next;
    DWORD inherit = wcscmp(kind, L"directory") ? 0 : CONTAINER_INHERIT_ACE | OBJECT_INHERIT_ACE;
    if (!InitializeAcl(&next.acl, sizeof next, ACL_REVISION)
      || !AddAccessAllowedAceEx(&next.acl, ACL_REVISION, inherit, FILE_ALL_ACCESS, sid)) return dacl_failed("AddAccessAllowedAceEx", GetLastError());
    error = SetNamedSecurityInfoW(path, SE_FILE_OBJECT,
      OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, sid, NULL, &next.acl, NULL);
    if (error) return dacl_failed("SetNamedSecurityInfoW", error);
  }
  PSID owner = NULL;
  PACL acl = NULL;
  PSECURITY_DESCRIPTOR descriptor = NULL;
  error = GetNamedSecurityInfoW(path, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &owner, NULL, &acl, NULL, &descriptor);
  if (error) return dacl_failed("GetNamedSecurityInfoW", error);
  void *entry = NULL;
  if (!owner || !EqualSid(owner, sid) || !acl || acl->AceCount != 1 || !GetAce(acl, 0, &entry)) return 9;
  const ACCESS_ALLOWED_ACE *ace = entry;
  if (ace->Header.AceType != ACCESS_ALLOWED_ACE_TYPE || ace->Header.AceFlags & INHERITED_ACE
    || !EqualSid((PSID)&ace->SidStart, sid) || (ace->Mask & FILE_ALL_ACCESS) != FILE_ALL_ACCESS) return 9;
  return 0;
}

int main(int argc, char **argv) {
  if (argc > 1 && !strcmp(argv[1], "--dacl-apply")) return dacl(1);
  if (argc > 1 && !strcmp(argv[1], "--dacl-verify")) return dacl(0);
  if (argc > 1 && !strcmp(argv[1], "--foreground")) return foreground();
  if (argc > 1 && !strcmp(argv[1], "--table")) return from_table(0, NULL);
  if (argc > 1 && !strcmp(argv[1], "--identities")) return from_table(argc - 2, argv + 2);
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
