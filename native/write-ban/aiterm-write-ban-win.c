// Fork write-ban helper (ADR 0140), Windows. Usage: aiterm-write-ban.exe [--probe] FOLDER -- CMD [ARG...]
// The CLI runs under a restricted copy of this process's token: no privileges (no backup/restore/take-ownership
// bypass), and a second access check against the token's own user/group SIDs plus one Aiterm marker SID.
// FOLDER carries an inheritable Deny ACE for write-type rights to that marker SID, so only processes started by this
// helper are refused inside it; every other process (the main seat included) is unaffected, and writes elsewhere
// pass the second check through the user and group SIDs. An OWNER RIGHTS ACE equal to the owner's implicit rights
// (READ_CONTROL | WRITE_DAC) removes the implicit WRITE_DAC the marker-bearing owner would otherwise keep.
// The ACEs are inert for any token without the marker, so they stay after the fork ends (no cleanup state).
// The CLI and its children run in a kill-on-close job; the helper waits and exits with the CLI's code.
// Fails closed: exit 126 before CMD starts. Built by scripts/build-write-ban.mjs.
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <shellapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>

// NT SERVICE\AitermWriteBan (sc showsid AitermWriteBan): a service SID no account or service holds.
static const wchar_t *MARKER = L"S-1-5-80-514291735-1343965553-2406807490-797346590-2268465857";
#define BAN_MASK (FILE_WRITE_DATA | FILE_APPEND_DATA | FILE_WRITE_EA | FILE_WRITE_ATTRIBUTES | FILE_DELETE_CHILD | DELETE | WRITE_DAC | WRITE_OWNER)
#define INHERIT (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE)

static void die(const char *what, DWORD err) {
  fprintf(stderr, "aiterm write-ban: %s: error %lu\n", what, (unsigned long)err);
  exit(126);
}

static int has_ace(PACL dacl, PSID sid, BYTE type, ACCESS_MASK mask) {
  ACL_SIZE_INFORMATION info;
  if (!dacl || !GetAclInformation(dacl, &info, sizeof info, AclSizeInformation)) return 0;
  for (DWORD i = 0; i < info.AceCount; i++) {
    ACE_HEADER *h;
    if (!GetAce(dacl, i, (void **)&h) || h->AceType != type || (h->AceFlags & INHERIT) != INHERIT || (h->AceFlags & INHERITED_ACE)) continue;
    ACCESS_ALLOWED_ACE *a = (ACCESS_ALLOWED_ACE *)h; // same layout for ACCESS_DENIED_ACE
    if (a->Mask == mask && EqualSid((PSID)&a->SidStart, sid)) return 1;
  }
  return 0;
}

// Whether an entry's effective DACL (explicit or inherited) already refuses the marker: the marker's Deny comes before
// every Allow of a banned right, and OWNER RIGHTS is there. On a folder both must also pass to new entries.
static int covered(PACL dacl, PSID marker, PSID owner_rights, int is_dir) {
  ACL_SIZE_INFORMATION info;
  int deny = 0, own = 0;
  if (!dacl) return 0;
  if (!GetAclInformation(dacl, &info, sizeof info, AclSizeInformation)) die("read ACL", GetLastError());
  for (DWORD i = 0; i < info.AceCount; i++) {
    ACE_HEADER *h;
    if (!GetAce(dacl, i, (void **)&h) || (h->AceFlags & INHERIT_ONLY_ACE)) continue;
    ACCESS_ALLOWED_ACE *a = (ACCESS_ALLOWED_ACE *)h;
    int passes_on = !is_dir || (h->AceFlags & INHERIT) == INHERIT;
    if (h->AceType == ACCESS_DENIED_ACE_TYPE && passes_on && (a->Mask & BAN_MASK) == BAN_MASK && EqualSid((PSID)&a->SidStart, marker)) deny = 1;
    if (h->AceType == ACCESS_ALLOWED_ACE_TYPE) {
      if (!deny && (a->Mask & BAN_MASK)) return 0;
      if (passes_on && EqualSid((PSID)&a->SidStart, owner_rights)) own = 1;
    }
  }
  return deny && own;
}

// Reads the entry's DACL. The folder itself must also carry the two ACEs explicitly, so they do not depend on its parent.
static DWORD read_entry(const wchar_t *path, PSID marker, PSID owner_rights, int is_dir, int is_root,
                        PACL *dacl, PSECURITY_DESCRIPTOR *sd, int *ok) {
  *dacl = NULL; *sd = NULL; *ok = 0;
  DWORD r = GetNamedSecurityInfoW(path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, NULL, NULL, dacl, NULL, sd);
  if (r == ERROR_SUCCESS)
    *ok = covered(*dacl, marker, owner_rights, is_dir) &&
          (!is_root || (has_ace(*dacl, marker, ACCESS_DENIED_ACE_TYPE, BAN_MASK) && has_ace(*dacl, owner_rights, ACCESS_ALLOWED_ACE_TYPE, READ_CONTROL | WRITE_DAC)));
  return r;
}

// Puts the two ACEs on the entry (once) and writes its DACL, which makes Windows propagate them over the tree below.
static DWORD write_acl(const wchar_t *path, PACL dacl, PSID marker, PSID owner_rights) {
  if (has_ace(dacl, marker, ACCESS_DENIED_ACE_TYPE, BAN_MASK) && has_ace(dacl, owner_rights, ACCESS_ALLOWED_ACE_TYPE, READ_CONTROL | WRITE_DAC))
    return ERROR_SUCCESS;
  PACL next = NULL;
  EXPLICIT_ACCESS_W e[2]; ZeroMemory(e, sizeof e);
  e[0].grfAccessPermissions = BAN_MASK; e[0].grfAccessMode = DENY_ACCESS; e[0].grfInheritance = SUB_CONTAINERS_AND_OBJECTS_INHERIT;
  e[0].Trustee.TrusteeForm = TRUSTEE_IS_SID; e[0].Trustee.ptstrName = (LPWSTR)marker;
  e[1].grfAccessPermissions = READ_CONTROL | WRITE_DAC; e[1].grfAccessMode = GRANT_ACCESS; e[1].grfInheritance = SUB_CONTAINERS_AND_OBJECTS_INHERIT;
  e[1].Trustee.TrusteeForm = TRUSTEE_IS_SID; e[1].Trustee.ptstrName = (LPWSTR)owner_rights;
  DWORD r = SetEntriesInAclW(2, e, dacl, &next);
  if (r != ERROR_SUCCESS) die("build ACL", r);
  r = SetNamedSecurityInfoW((LPWSTR)path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, NULL, NULL, next, NULL);
  LocalFree(next);
  return r;
}

static int not_found(DWORD err) { return err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND; }
static int busy(DWORD err) { return err == ERROR_ACCESS_DENIED || err == ERROR_SHARING_VIOLATION || err == ERROR_LOCK_VIOLATION; }
static int vanished(const wchar_t *path) { return GetFileAttributesW(path) == INVALID_FILE_ATTRIBUTES && not_found(GetLastError()); }

// A build deletes and locks files while the walk runs: wait about 1 s per entry, 10 s in all.
static int backoff(int *attempt) {
  static const DWORD wait[] = {4, 8, 16, 32, 64, 128, 250, 500};
  static DWORD slept;
  if (*attempt >= (int)(sizeof wait / sizeof *wait) || slept + wait[*attempt] > 10000) return 0;
  Sleep(wait[*attempt]);
  slept += wait[(*attempt)++];
  return 1;
}

// Makes one entry covered. Returns 0 when an entry below the folder has vanished; dies when a live one stays uncovered.
static int ensure_entry(const wchar_t *path, PSID marker, PSID owner_rights, int is_dir, int is_root) {
  for (int attempt = 0;;) {
    PACL dacl; PSECURITY_DESCRIPTOR sd; int ok, wrote = 0;
    DWORD r = read_entry(path, marker, owner_rights, is_dir, is_root, &dacl, &sd, &ok);
    if (r == ERROR_SUCCESS && !ok) {
      r = write_acl(path, dacl, marker, owner_rights);
      wrote = 1;
      LocalFree(sd);
      // A failed propagation below a folder can still have written the folder itself: the entry decides, not the result.
      DWORD again = read_entry(path, marker, owner_rights, is_dir, is_root, &dacl, &sd, &ok);
      if (r == ERROR_SUCCESS && again != ERROR_SUCCESS) { r = again; wrote = 0; }
      else if (r == ERROR_SUCCESS && !ok) r = ERROR_INVALID_ACL;
    }
    LocalFree(sd);
    if (ok) return 1;
    // A write may report "not found" for something that vanished below a live folder.
    if (!is_root && (vanished(path) || (!wrote && not_found(r)))) return 0;
    if (!(busy(r) || (wrote && not_found(r))) || !backoff(&attempt)) die(wrote ? "write ACL" : "read ACL", r);
  }
}

// One pre-order walk below dir: every entry gets covered before the walk goes into it (an interrupted propagation, a
// moved-in entry, inheritance switched off). Junctions and symlinks are never followed or changed.
static void stamp_tree(const wchar_t *dir, PSID marker, PSID owner_rights, int is_root) {
  size_t n = wcslen(dir) + MAX_PATH + 3;
  wchar_t *path = malloc(n * sizeof *path);
  if (!path) die("walk", ERROR_OUTOFMEMORY);
  int attempt = 0;
  for (;;) {
    swprintf(path, n, L"%ls\\*", dir);
    WIN32_FIND_DATAW f;
    DWORD err;
    HANDLE h = FindFirstFileExW(path, FindExInfoBasic, &f, FindExSearchNameMatch, NULL, FIND_FIRST_EX_LARGE_FETCH);
    if (h != INVALID_HANDLE_VALUE) {
      do {
        if (!wcscmp(f.cFileName, L".") || !wcscmp(f.cFileName, L"..") || (f.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)) continue;
        swprintf(path, n, L"%ls\\%ls", dir, f.cFileName);
        int is_dir = (f.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
        if (ensure_entry(path, marker, owner_rights, is_dir, 0) && is_dir) stamp_tree(path, marker, owner_rights, 0);
      } while (FindNextFileW(h, &f));
      err = GetLastError();
      FindClose(h);
      if (err == ERROR_NO_MORE_FILES) break;
    } else {
      err = GetLastError();
      if (!is_root && not_found(err)) break;
    }
    if (!is_root && vanished(dir)) break;
    if (!busy(err) || !backoff(&attempt)) die("walk", err);
  }
  free(path);
}

// The folder and everything already below it carry the two ACEs; new entries inherit them. A covered entry is only read.
static void ensure_folder_acl(const wchar_t *root, PSID marker) {
  PSID owner_rights = NULL;
  if (!ConvertStringSidToSidW(L"S-1-3-4", &owner_rights)) die("owner rights SID", GetLastError());
  ensure_entry(root, marker, owner_rights, 1, 1);
  stamp_tree(root, marker, owner_rights, 1);
  LocalFree(owner_rights);
}

static HANDLE restricted_token(PSID marker) {
  HANDLE self, out;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ASSIGN_PRIMARY | TOKEN_ADJUST_DEFAULT | TOKEN_ADJUST_SESSIONID, &self))
    die("open token", GetLastError());
  DWORD n = 0;
  GetTokenInformation(self, TokenGroups, NULL, 0, &n);
  TOKEN_GROUPS *groups = malloc(n);
  if (!groups || !GetTokenInformation(self, TokenGroups, groups, n, &n)) die("token groups", GetLastError());
  BYTE userbuf[SECURITY_MAX_SID_SIZE + sizeof(TOKEN_USER)];
  if (!GetTokenInformation(self, TokenUser, userbuf, sizeof userbuf, &n)) die("token user", GetLastError());
  PSID restricted_sid = NULL;
  if (!ConvertStringSidToSidW(L"S-1-5-12", &restricted_sid)) die("restricted SID", GetLastError());
  SID_AND_ATTRIBUTES *sids = calloc(groups->GroupCount + 3, sizeof *sids);
  DWORD c = 0;
  sids[c++].Sid = ((TOKEN_USER *)userbuf)->User.Sid;
  for (DWORD i = 0; i < groups->GroupCount; i++) {
    DWORD a = groups->Groups[i].Attributes;
    if ((a & SE_GROUP_ENABLED) && !(a & SE_GROUP_USE_FOR_DENY_ONLY) && !(a & SE_GROUP_INTEGRITY)) sids[c++].Sid = groups->Groups[i].Sid;
  }
  sids[c++].Sid = restricted_sid;
  sids[c++].Sid = marker;
  if (!CreateRestrictedToken(self, DISABLE_MAX_PRIVILEGE, 0, NULL, 0, NULL, c, sids, &out)) die("restricted token", GetLastError());
  CloseHandle(self);
  return out;
}

// MSVC argv quoting (CommandLineToArgvW rules), so the CLI sees exactly the arguments the launch line gave.
static void append_arg(wchar_t **buf, size_t *len, size_t *cap, const wchar_t *arg) {
  size_t need = *len + wcslen(arg) * 2 + 4;
  if (need > *cap) { *cap = need * 2; *buf = realloc(*buf, *cap * sizeof(wchar_t)); }
  wchar_t *p = *buf + *len;
  if (*len) *p++ = L' ';
  int quote = !*arg || wcspbrk(arg, L" \t\"") != NULL;
  if (quote) *p++ = L'"';
  for (const wchar_t *s = arg;; s++) {
    size_t bs = 0;
    while (*s == L'\\') { s++; bs++; }
    if (!*s) { for (size_t k = 0; k < (quote ? bs * 2 : bs); k++) *p++ = L'\\'; break; }
    if (*s == L'"') { for (size_t k = 0; k < bs * 2 + 1; k++) *p++ = L'\\'; *p++ = L'"'; }
    else { for (size_t k = 0; k < bs; k++) *p++ = L'\\'; *p++ = *s; }
  }
  if (quote) *p++ = L'"';
  *p = 0;
  *len = p - *buf;
}

int main(void) {
  int argc; wchar_t **argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  int i = 1, probe = 0;
  if (i < argc && !wcscmp(argv[i], L"--probe")) { probe = 1; i++; }
  if (i >= argc) { fprintf(stderr, "aiterm write-ban: usage: [--probe] FOLDER -- CMD...\n"); return 126; }
  wchar_t folder[MAX_PATH * 4];
  if (!GetFullPathNameW(argv[i++], MAX_PATH * 4, folder, NULL)) die("folder", GetLastError());
  DWORD attrs = GetFileAttributesW(folder);
  if (attrs == INVALID_FILE_ATTRIBUTES || !(attrs & FILE_ATTRIBUTE_DIRECTORY)) die("folder", ERROR_PATH_NOT_FOUND);
  if (!probe && (i + 1 >= argc || wcscmp(argv[i], L"--"))) { fprintf(stderr, "aiterm write-ban: missing -- CMD\n"); return 126; }
  // \\?\ lets every call reach paths over MAX_PATH; a network folder keeps its own form.
  wchar_t root[MAX_PATH * 4 + 8];
  swprintf(root, sizeof root / sizeof *root, folder[1] == L':' ? L"\\\\?\\%ls" : L"%ls", folder);
  size_t root_len = wcslen(root);
  while (root_len && root[root_len - 1] == L'\\') root[--root_len] = 0;
  PSID marker = NULL;
  if (!ConvertStringSidToSidW(MARKER, &marker)) die("marker SID", GetLastError());
  ensure_folder_acl(root, marker);
  HANDLE token = restricted_token(marker);

  if (probe) {
    // Prove the ban: under the restricted token a new file inside the folder must be refused.
    wchar_t file[MAX_PATH * 4 + 64];
    swprintf(file, sizeof file / sizeof *file, L"%ls\\.aiterm-write-ban-probe-%lu", root, (unsigned long)GetCurrentProcessId());
    if (!ImpersonateLoggedOnUser(token)) die("impersonate", GetLastError());
    HANDLE h = CreateFileW(file, GENERIC_WRITE, 0, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
    DWORD err = GetLastError();
    RevertToSelf();
    if (h != INVALID_HANDLE_VALUE) { CloseHandle(h); DeleteFileW(file); fprintf(stderr, "aiterm write-ban: probe write was not refused\n"); return 126; }
    if (err != ERROR_ACCESS_DENIED) die("probe write", err);
    printf("restricted-token\n");
    return 0;
  }

  wchar_t *line = NULL; size_t len = 0, cap = 0;
  for (int k = i + 1; k < argc; k++) append_arg(&line, &len, &cap, argv[k]);
  HANDLE job = CreateJobObjectW(NULL, NULL);
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION lim; ZeroMemory(&lim, sizeof lim);
  lim.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!job || !SetInformationJobObject(job, JobObjectExtendedLimitInformation, &lim, sizeof lim)) die("job", GetLastError());
  STARTUPINFOW si; ZeroMemory(&si, sizeof si); si.cb = sizeof si;
  PROCESS_INFORMATION pi;
  if (!CreateProcessAsUserW(token, NULL, line, NULL, NULL, TRUE, CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT, NULL, NULL, &si, &pi))
    die("start", GetLastError());
  if (!AssignProcessToJobObject(job, pi.hProcess)) { TerminateProcess(pi.hProcess, 126); die("job assign", GetLastError()); }
  ResumeThread(pi.hThread);
  WaitForSingleObject(pi.hProcess, INFINITE);
  DWORD code = 126;
  GetExitCodeProcess(pi.hProcess, &code);
  return (int)code;
}
