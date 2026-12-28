// Tells Neo Toolkit when the foot pedal of a CZUR scanner is pressed (Windows).
// What the pedal is and how it answers: see pedal-mac.c. Here the control unit is reached through
// DirectShow, next to the program that shows the picture; no driver is needed.
//
// Prints one word per line: looking, ready, press, lost. Ends when its input is closed.
#include <windows.h>
#include <dshow.h>
#include <ks.h>
#include <ksmedia.h>
#include <ksproxy.h>
#include <vidcap.h>
#include <cstdio>
#include <cstring>
#include <cwchar>

static const GUID UNIT = {0x63610682, 0x5070, 0x49ab, {0xb8, 0xcc, 0xb3, 0x85, 0x5e, 0x8d, 0x22, 0x1d}};
static const ULONG PEDAL = 0x11;
static const BYTE IDLE[4] = {0x7a, 0x20, 0x00, 0xa7}, PRESSED[4] = {0x7a, 0x20, 0x01, 0xa7};

struct Scanner {
  IBaseFilter *filter = nullptr;
  IKsControl *control = nullptr;
  ULONG node = 0;
};

static void say(const char *word) { puts(word); fflush(stdout); }

template <class T> static void drop(T *&p) { if (p) p->Release(); p = nullptr; }

/** Ends the program when the app has closed our input. */
static DWORD WINAPI watchInput(LPVOID) {
  char buf[64];
  DWORD got = 0;
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  while (ReadFile(in, buf, sizeof buf, &got, nullptr) && got > 0) {}
  ExitProcess(0);
}

static HRESULT ask(Scanner &s, ULONG flags, BYTE *value) {
  KSP_NODE p = {};
  ULONG got = 0;
  p.Property.Set = UNIT;
  p.Property.Id = PEDAL;
  p.Property.Flags = flags | KSPROPERTY_TYPE_TOPOLOGY;
  p.NodeId = s.node;
  return s.control->KsProperty(reinterpret_cast<PKSPROPERTY>(&p), sizeof p, value, 4, &got);
}
static HRESULT readPedal(Scanner &s, BYTE *value) { return ask(s, KSPROPERTY_TYPE_GET, value); }
static HRESULT clearPedal(Scanner &s) { BYTE v[4]; memcpy(v, IDLE, 4); return ask(s, KSPROPERTY_TYPE_SET, v); }

static void closeScanner(Scanner &s) { drop(s.control); drop(s.filter); }

static bool answers(Scanner &s) {
  BYTE v[4] = {};
  return SUCCEEDED(readPedal(s, v)) && (!memcmp(v, IDLE, 4) || !memcmp(v, PRESSED, 4)) && SUCCEEDED(clearPedal(s));
}

/** Tries every node of the camera that belongs to its maker; one of them is the control unit. */
static bool findUnit(Scanner &s) {
  IKsTopologyInfo *info = nullptr;
  DWORD nodes = 0;
  bool ok = false;
  if (FAILED(s.filter->QueryInterface(__uuidof(IKsTopologyInfo), reinterpret_cast<void **>(&info)))) return false;
  info->get_NumNodes(&nodes);
  for (DWORD n = 0; n < nodes && !ok; n++) {
    GUID type = {};
    if (FAILED(info->get_NodeType(n, &type)) || !IsEqualGUID(type, KSNODETYPE_DEV_SPECIFIC)) continue;
    s.node = n;
    if (SUCCEEDED(info->CreateNodeInstance(n, __uuidof(IKsControl), reinterpret_cast<void **>(&s.control)))) ok = answers(s);
    if (!ok) drop(s.control);
    if (!ok && SUCCEEDED(s.filter->QueryInterface(__uuidof(IKsControl), reinterpret_cast<void **>(&s.control)))) ok = answers(s);
    if (!ok) drop(s.control);
  }
  drop(info);
  return ok;
}

static bool isCzur(IMoniker *camera) {
  IPropertyBag *bag = nullptr;
  VARIANT path;
  bool yes = false;
  VariantInit(&path);
  if (FAILED(camera->BindToStorage(nullptr, nullptr, __uuidof(IPropertyBag), reinterpret_cast<void **>(&bag)))) return false;
  if (SUCCEEDED(bag->Read(L"DevicePath", &path, nullptr)) && path.vt == VT_BSTR && path.bstrVal) {
    _wcslwr_s(path.bstrVal, SysStringLen(path.bstrVal) + 1);
    yes = wcsstr(path.bstrVal, L"vid_1e4f") != nullptr;
  }
  VariantClear(&path);
  drop(bag);
  return yes;
}

static bool openScanner(Scanner &s) {
  ICreateDevEnum *devices = nullptr;
  IEnumMoniker *cameras = nullptr;
  IMoniker *camera = nullptr;
  bool ok = false;
  if (FAILED(CoCreateInstance(CLSID_SystemDeviceEnum, nullptr, CLSCTX_INPROC_SERVER, __uuidof(ICreateDevEnum), reinterpret_cast<void **>(&devices)))) return false;
  if (devices->CreateClassEnumerator(CLSID_VideoInputDeviceCategory, &cameras, 0) == S_OK) {
    while (!ok && cameras->Next(1, &camera, nullptr) == S_OK) {
      if (isCzur(camera) && SUCCEEDED(camera->BindToObject(nullptr, nullptr, __uuidof(IBaseFilter), reinterpret_cast<void **>(&s.filter)))) {
        ok = findUnit(s);
        if (!ok) closeScanner(s);
      }
      drop(camera);
    }
  }
  drop(cameras);
  drop(devices);
  return ok;
}

int main() {
  CreateThread(nullptr, 0, watchInput, nullptr, 0, nullptr);
  if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return 1;
  Scanner s;
  say("looking");
  for (;;) {
    while (!openScanner(s)) Sleep(1000);
    say("ready");
    for (int failed = 0; failed < 5;) {
      BYTE v[4] = {};
      Sleep(50);
      if (FAILED(readPedal(s, v))) { failed++; continue; }
      failed = 0;
      if (!memcmp(v, PRESSED, 4)) { clearPedal(s); say("press"); }
    }
    closeScanner(s);
    say("lost");
  }
}
