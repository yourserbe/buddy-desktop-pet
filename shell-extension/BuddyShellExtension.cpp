#include <windows.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <strsafe.h>
#include <objbase.h>
#include <vector>
#include <string>

// DllRegisterServer 必须用 DLL 自身模块句柄定位路径，不能用函数地址凑合。
HMODULE g_buddyModule = nullptr;

namespace {

const wchar_t kFileClsid[] = L"{6F3A9D4C-2B7E-4F1A-9C6D-5A8B7C9D0E1F}";
const wchar_t kDesktopClsid[] = L"{7A4B0E5D-3C8F-4A2B-9D7E-6B9C8D0E1F2A}";
const wchar_t kSettingsKey[] = L"Software\\WorkBuddyDesktopPet\\ShellBridge";

std::wstring ReadRegString(HKEY root, const wchar_t* subKey, const wchar_t* name, const wchar_t* fallback) {
  std::wstring value = fallback;
  HKEY key = nullptr;
  if (RegOpenKeyExW(root, subKey, 0, KEY_READ, &key) != ERROR_SUCCESS) return value;
  wchar_t buffer[2048];
  DWORD size = sizeof(buffer);
  DWORD type = 0;
  if (RegQueryValueExW(key, name, nullptr, &type, reinterpret_cast<LPBYTE>(buffer), &size) == ERROR_SUCCESS &&
      (type == REG_SZ || type == REG_EXPAND_SZ)) {
    buffer[ARRAYSIZE(buffer) - 1] = L'\0';
    value = buffer;
  }
  RegCloseKey(key);
  return value;
}

DWORD ReadRegDword(HKEY root, const wchar_t* subKey, const wchar_t* name, DWORD fallback) {
  HKEY key = nullptr;
  if (RegOpenKeyExW(root, subKey, 0, KEY_READ, &key) != ERROR_SUCCESS) return fallback;
  DWORD value = fallback;
  DWORD size = sizeof(value);
  DWORD type = 0;
  RegQueryValueExW(key, name, nullptr, &type, reinterpret_cast<LPBYTE>(&value), &size);
  RegCloseKey(key);
  return value;
}

std::wstring FileName(const std::wstring& path) {
  size_t pos = path.find_last_of(L"\\/");
  return pos == std::wstring::npos ? path : path.substr(pos + 1);
}

std::string Utf8(const std::wstring& value) {
  if (value.empty()) return {};
  int size = WideCharToMultiByte(CP_UTF8, 0, value.c_str(), -1, nullptr, 0, nullptr, nullptr);
  if (size <= 0) return {};
  std::string out(static_cast<size_t>(size - 1), '\0');
  WideCharToMultiByte(CP_UTF8, 0, value.c_str(), -1, &out[0], size, nullptr, nullptr);
  return out;
}

std::string JsonEscape(const std::wstring& value) {
  std::string input = Utf8(value);
  std::string out;
  out.reserve(input.size() + 8);
  for (unsigned char ch : input) {
    switch (ch) {
      case '\\': out += "\\\\"; break;
      case '"': out += "\\\""; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (ch < 0x20) {
          char buf[7];
          sprintf_s(buf, "\\u%04x", ch);
          out += buf;
        } else {
          out += static_cast<char>(ch);
        }
    }
  }
  return out;
}

std::wstring RequestsDir(const std::wstring& userDataDir) {
  return userDataDir + L"\\shell-requests";
}

bool EnsureDirectory(const std::wstring& dir) {
  if (dir.empty()) return false;
  int result = SHCreateDirectoryExW(nullptr, dir.c_str(), nullptr);
  return result == ERROR_SUCCESS || result == ERROR_ALREADY_EXISTS || result == ERROR_FILE_EXISTS;
}

bool WriteUtf8File(const std::wstring& path, const std::string& content) {
  HANDLE file = CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) return false;
  DWORD written = 0;
  BOOL ok = WriteFile(file, content.data(), static_cast<DWORD>(content.size()), &written, nullptr);
  CloseHandle(file);
  return ok && written == content.size();
}

std::wstring NewGuidString() {
  GUID id;
  if (FAILED(CoCreateGuid(&id))) return L"request";
  wchar_t buffer[64] = {};
  StringFromGUID2(id, buffer, ARRAYSIZE(buffer));
  return buffer;
}

bool LaunchBuddy(const std::wstring& exePath, const std::wstring& requestPath) {
  if (exePath.empty()) return false;
  std::wstring args = L" --shell-request \"" + requestPath + L"\"";
  SHELLEXECUTEINFOW info = {};
  info.cbSize = sizeof(info);
  info.fMask = SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC;
  info.lpVerb = L"open";
  info.lpFile = exePath.c_str();
  info.lpParameters = args.c_str();
  info.nShow = SW_SHOWNORMAL;
  return SUCCEEDED(ShellExecuteExW(&info));
}

class BuddyContextMenu final : public IShellExtInit, public IContextMenu {
 public:
  BuddyContextMenu(bool desktop) : m_desktop(desktop) {}
  ~BuddyContextMenu() { CoTaskMemFree(m_pidlFolder); }

  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    *ppv = nullptr;
    if (riid == IID_IUnknown || riid == IID_IShellExtInit) {
      *ppv = static_cast<IShellExtInit*>(this);
    } else if (riid == IID_IContextMenu) {
      *ppv = static_cast<IContextMenu*>(this);
    } else {
      return E_NOINTERFACE;
    }
    AddRef();
    return S_OK;
  }

  ULONG STDMETHODCALLTYPE AddRef() override { return ++m_ref; }
  ULONG STDMETHODCALLTYPE Release() override {
    ULONG ref = --m_ref;
    if (!ref) delete this;
    return ref;
  }

  HRESULT STDMETHODCALLTYPE Initialize(PCIDLIST_ABSOLUTE pidlFolder, IDataObject* dataObject, HKEY) override {
    CoTaskMemFree(m_pidlFolder);
    m_pidlFolder = nullptr;
    m_paths.clear();
    if (pidlFolder) {
      m_pidlFolder = ILClone(pidlFolder);
    }
    if (m_desktop || !dataObject) return S_OK;

    FORMATETC format = { CF_HDROP, nullptr, DVASPECT_CONTENT, -1, TYMED_HGLOBAL };
    STGMEDIUM medium = {};
    if (SUCCEEDED(dataObject->GetData(&format, &medium)) && medium.hGlobal) {
      HDROP drop = static_cast<HDROP>(medium.hGlobal);
      UINT count = DragQueryFileW(drop, 0xFFFFFFFF, nullptr, 0);
      for (UINT i = 0; i < count; ++i) {
        UINT length = DragQueryFileW(drop, i, nullptr, 0);
        if (!length) continue;
        std::vector<wchar_t> buffer(length + 1);
        if (DragQueryFileW(drop, i, buffer.data(), length + 1) > 0) {
          m_paths.emplace_back(buffer.data());
        }
      }
      ReleaseStgMedium(&medium);
      return S_OK;
    }

    // 某些 Shell 项只提供 CFSTR_SHELLIDLIST；用 IShellItemArray 兜底。
    format.cfFormat = static_cast<CLIPFORMAT>(RegisterClipboardFormatW(CFSTR_SHELLIDLIST));
    if (SUCCEEDED(dataObject->GetData(&format, &medium)) && medium.hGlobal) {
      IShellItemArray* items = nullptr;
      if (SUCCEEDED(SHCreateShellItemArrayFromDataObject(dataObject, IID_PPV_ARGS(&items)))) {
        DWORD count = 0;
        items->GetCount(&count);
        for (DWORD i = 0; i < count; ++i) {
          IShellItem* item = nullptr;
          PWSTR path = nullptr;
          if (SUCCEEDED(items->GetItemAt(i, &item)) && SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &path))) {
            m_paths.emplace_back(path);
            CoTaskMemFree(path);
          }
          if (item) item->Release();
        }
        items->Release();
      }
      ReleaseStgMedium(&medium);
    }
    return S_OK;
  }

  HRESULT STDMETHODCALLTYPE QueryContextMenu(HMENU menu, UINT index, UINT first, UINT last, UINT flags) override {
    if ((flags & CMF_DEFAULTONLY) || !menu || first >= last) return MAKE_HRESULT(SEVERITY_SUCCESS, 0, 0);
    if (!ReadRegDword(HKEY_CURRENT_USER, kSettingsKey, L"Enabled", 1)) return MAKE_HRESULT(SEVERITY_SUCCESS, 0, 0);

    std::wstring petName = ReadRegString(HKEY_CURRENT_USER, kSettingsKey, L"PetName", L"Buddy");
    std::wstring userDataDir = ReadRegString(HKEY_CURRENT_USER, kSettingsKey, L"UserDataDir", L"");
    if (petName.empty()) petName = L"Buddy";

    if (m_desktop) {
      std::wstring carryNamePath = userDataDir + L"\\file-interaction\\carry-name.txt";
      if (!PathFileExistsW(carryNamePath.c_str())) return MAKE_HRESULT(SEVERITY_SUCCESS, 0, 0);
      wchar_t nameBuffer[1024] = {};
      FILE* file = nullptr;
      _wfopen_s(&file, carryNamePath.c_str(), L"rb");
      if (!file) return MAKE_HRESULT(SEVERITY_SUCCESS, 0, 0);
      fgetws(nameBuffer, ARRAYSIZE(nameBuffer), file);
      fclose(file);
      std::wstring carryName = nameBuffer;
      while (!carryName.empty() && (carryName.back() == L'\r' || carryName.back() == L'\n')) carryName.pop_back();
      if (carryName.empty()) return MAKE_HRESULT(SEVERITY_SUCCESS, 0, 0);
      std::wstring text = petName + L"放下 " + carryName;
      InsertMenuW(menu, index++, MF_SEPARATOR | MF_BYPOSITION, 0, nullptr);
      InsertMenuW(menu, index++, MF_BYPOSITION | MF_STRING, first, text.c_str());
      return MAKE_HRESULT(SEVERITY_SUCCESS, 0, 1);
    }

    if (m_paths.size() != 1) return MAKE_HRESULT(SEVERITY_SUCCESS, 0, 0);
    const std::wstring& path = m_paths.front();
    if (!PathFileExistsW(path.c_str()) || PathIsRootW(path.c_str())) return MAKE_HRESULT(SEVERITY_SUCCESS, 0, 0);
    std::wstring name = FileName(path);
    std::wstring carryText = petName + L"举起 " + name;
    std::wstring destroyText = petName + L"摧毁 " + name;
    std::wstring chompText = petName + L"大嘴巴吞吐 " + name;
    InsertMenuW(menu, index++, MF_SEPARATOR | MF_BYPOSITION, 0, nullptr);
    InsertMenuW(menu, index++, MF_BYPOSITION | MF_STRING, first, carryText.c_str());
    InsertMenuW(menu, index++, MF_BYPOSITION | MF_STRING, first + 1, destroyText.c_str());
    InsertMenuW(menu, index++, MF_BYPOSITION | MF_STRING, first + 2, chompText.c_str());
    return MAKE_HRESULT(SEVERITY_SUCCESS, 0, 3);
  }

  HRESULT STDMETHODCALLTYPE InvokeCommand(LPCMINVOKECOMMANDINFO info) override {
    if (!info || HIWORD(reinterpret_cast<ULONG_PTR>(info->lpVerb)) != 0) return E_INVALIDARG;
    UINT command = LOWORD(reinterpret_cast<ULONG_PTR>(info->lpVerb));
    if (m_desktop) {
      if (command != 0) return E_INVALIDARG;
    } else if (command > 2 || m_paths.size() != 1) {
      return E_INVALIDARG;
    }

    std::wstring userDataDir = ReadRegString(HKEY_CURRENT_USER, kSettingsKey, L"UserDataDir", L"");
    std::wstring exePath = ReadRegString(HKEY_CURRENT_USER, kSettingsKey, L"ExePath", L"");
    if (userDataDir.empty() || exePath.empty() || !EnsureDirectory(RequestsDir(userDataDir))) return E_FAIL;

    std::wstring id = NewGuidString();
    std::wstring requestPath = RequestsDir(userDataDir) + L"\\" + id + L".json";
    POINT cursor = {};
    GetCursorPos(&cursor);
    std::string json = "{\"id\":\"" + JsonEscape(id) + "\",";
    json += "\"action\":\"" + std::string(m_desktop ? "place" : (command == 0 ? "carry" : (command == 1 ? "destroy" : "chomp"))) + "\",";
    if (!m_desktop) json += "\"paths\":[\"" + JsonEscape(m_paths.front()) + "\"],";
    else json += "\"paths\":[],";
    json += "\"x\":" + std::to_string(cursor.x) + ",\"y\":" + std::to_string(cursor.y) + ",\"source\":\"shell\"}";
    if (!WriteUtf8File(requestPath, json)) return E_FAIL;
    if (!LaunchBuddy(exePath, requestPath)) {
      DeleteFileW(requestPath.c_str());
      return E_FAIL;
    }
    return S_OK;
  }

  HRESULT STDMETHODCALLTYPE GetCommandString(UINT_PTR command, UINT type, UINT*, LPSTR text, UINT cch) override {
    if (type != GCS_HELPTEXTW || !text || !cch) return S_OK;
    const wchar_t* help = L"Buddy 桌宠文件互动";
    if (!m_desktop && command == 0) help = L"让 Buddy 走到文件位置并举起文件";
    if (!m_desktop && command == 1) help = L"让 Buddy 从天而降摧毁文件（需二次确认）";
    if (!m_desktop && command == 2) help = L"让 Buddy 用大嘴巴把文件吞进去再吐出来";
    if (m_desktop) help = L"让 Buddy 在当前桌面位置放下文件";
    StringCchCopyW(reinterpret_cast<PWSTR>(text), cch, help);
    return S_OK;
  }

 private:
  bool m_desktop = false;
  ULONG m_ref = 1;
  PIDLIST_ABSOLUTE m_pidlFolder = nullptr;
  std::vector<std::wstring> m_paths;
};

class BuddyClassFactory final : public IClassFactory {
 public:
  explicit BuddyClassFactory(bool desktop) : m_desktop(desktop) {}
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    *ppv = nullptr;
    if (riid == IID_IUnknown || riid == IID_IClassFactory) *ppv = this;
    else return E_NOINTERFACE;
    AddRef();
    return S_OK;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return ++m_ref; }
  ULONG STDMETHODCALLTYPE Release() override {
    ULONG ref = --m_ref;
    if (!ref) delete this;
    return ref;
  }
  HRESULT STDMETHODCALLTYPE CreateInstance(IUnknown* outer, REFIID riid, void** ppv) override {
    if (outer || !ppv) return E_POINTER;
    *ppv = nullptr;
    BuddyContextMenu* menu = new BuddyContextMenu(m_desktop);
    if (!menu) return E_OUTOFMEMORY;
    HRESULT hr = menu->QueryInterface(riid, ppv);
    menu->Release();
    return hr;
  }
  HRESULT STDMETHODCALLTYPE LockServer(BOOL) override { return S_OK; }
 private:
  bool m_desktop;
  ULONG m_ref = 1;
};

bool WriteRegValue(HKEY root, const wchar_t* subKey, const wchar_t* name, const wchar_t* value) {
  HKEY key = nullptr;
  if (RegCreateKeyExW(root, subKey, 0, nullptr, REG_OPTION_NON_VOLATILE, KEY_SET_VALUE, nullptr, &key, nullptr) != ERROR_SUCCESS) return false;
  LSTATUS status = RegSetValueExW(key, name, 0, REG_SZ, reinterpret_cast<const BYTE*>(value), static_cast<DWORD>((wcslen(value) + 1) * sizeof(wchar_t)));
  RegCloseKey(key);
  return status == ERROR_SUCCESS;
}

bool DeleteRegTree(HKEY root, const wchar_t* subKey) {
  return RegDeleteTreeW(root, subKey) == ERROR_SUCCESS || RegDeleteTreeW(root, subKey) == ERROR_FILE_NOT_FOUND;
}

}  // namespace

BOOL APIENTRY DllMain(HMODULE module, DWORD reason, LPVOID) {
  if (reason == DLL_PROCESS_ATTACH) g_buddyModule = module;
  return TRUE;
}

STDAPI DllCanUnloadNow() { return S_OK; }

STDAPI DllGetClassObject(REFCLSID clsid, REFIID riid, LPVOID* ppv) {
  if (!ppv) return E_POINTER;
  *ppv = nullptr;
  // 原实现把传入的 clsid 当作输出参数覆盖，导致所有类都被当成桌面菜单，
  // 文件右键的「举起 / 摧毁」因此永远不出现。这里改为只做比较。
  GUID desktopId = GUID_NULL;
  GUID fileId = GUID_NULL;
  if (FAILED(CLSIDFromString(kDesktopClsid, &desktopId)) ||
      FAILED(CLSIDFromString(kFileClsid, &fileId))) return CLASS_E_CLASSNOTAVAILABLE;
  bool desktop = IsEqualCLSID(clsid, desktopId) != FALSE;
  if (!desktop && IsEqualCLSID(clsid, fileId) == FALSE) return CLASS_E_CLASSNOTAVAILABLE;
  BuddyClassFactory* factory = new BuddyClassFactory(desktop);
  if (!factory) return E_OUTOFMEMORY;
  HRESULT hr = factory->QueryInterface(riid, ppv);
  factory->Release();
  return hr;
}

STDAPI DllRegisterServer() {
  wchar_t modulePath[MAX_PATH] = {};
  GetModuleFileNameW(g_buddyModule, modulePath, ARRAYSIZE(modulePath));
  const wchar_t* classes = L"Software\\Classes";
  for (const wchar_t* clsid : { kFileClsid, kDesktopClsid }) {
    std::wstring base = std::wstring(classes) + L"\\CLSID\\" + clsid;
    if (!WriteRegValue(HKEY_CURRENT_USER, base.c_str(), nullptr, L"Buddy Desktop Pet Context Menu")) return E_FAIL;
    if (!WriteRegValue(HKEY_CURRENT_USER, (base + L"\\InprocServer32").c_str(), nullptr, modulePath)) return E_FAIL;
    if (!WriteRegValue(HKEY_CURRENT_USER, (base + L"\\InprocServer32").c_str(), L"ThreadingModel", L"Apartment")) return E_FAIL;
  }
  if (!WriteRegValue(HKEY_CURRENT_USER, L"Software\\Classes\\AllFilesystemObjects\\shellex\\ContextMenuHandlers\\BuddyFileInteraction", nullptr, kFileClsid)) return E_FAIL;
  if (!WriteRegValue(HKEY_CURRENT_USER, L"Software\\Classes\\DesktopBackground\\shellex\\ContextMenuHandlers\\BuddyDesktopInteraction", nullptr, kDesktopClsid)) return E_FAIL;
  return S_OK;
}

STDAPI DllUnregisterServer() {
  const wchar_t* classes = L"Software\\Classes";
  for (const wchar_t* clsid : { kFileClsid, kDesktopClsid }) {
    std::wstring base = std::wstring(classes) + L"\\CLSID\\" + clsid;
    DeleteRegTree(HKEY_CURRENT_USER, base.c_str());
  }
  DeleteRegTree(HKEY_CURRENT_USER, L"Software\\Classes\\AllFilesystemObjects\\shellex\\ContextMenuHandlers\\BuddyFileInteraction");
  DeleteRegTree(HKEY_CURRENT_USER, L"Software\\Classes\\DesktopBackground\\shellex\\ContextMenuHandlers\\BuddyDesktopInteraction");
  return S_OK;
}

// v3.4.5：供 regsvr32 /s /n /i 调用的「刷新右键菜单」入口。
// 只广播 SHCNE_ASSOCCHANGED，不写注册表、不注册 COM；解决首次安装后
// Explorer 缓存了旧菜单导致 Buddy 静态动词不显示的问题。
STDAPI DllInstall(BOOL bInstall, LPCWSTR pszCmdLine) {
  UNREFERENCED_PARAMETER(bInstall);
  UNREFERENCED_PARAMETER(pszCmdLine);
  SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, nullptr, nullptr);
  return S_OK;
}
