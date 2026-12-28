// Tells Neo Toolkit when the foot pedal of a CZUR scanner is pressed (macOS).
//
// The pedal plugs into the scanner and is no keyboard: the scanner sets a "pressed" flag in control 0x11 of
// its own camera control unit, and keeps it set until it is cleared. Values: 7a 20 00 a7 idle, 7a 20 01 a7
// pressed; writing the idle value clears it. The protocol was worked out by the folio project for the
// Shine Ultra Pro (https://github.com/berzdev/folio/blob/main/docs/protocol/czur-shine-ultra-pro.md) and
// checked on a Shine Ultra (ET13R, 1e4f:1301).
//
// Prints one word per line: looking, ready, press, lost. Ends when its input is closed.
#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOCFPlugIn.h>
#include <IOKit/IOKitLib.h>
#include <IOKit/usb/IOUSBLib.h>
#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#define VENDOR 0x1e4f
#define PEDAL 0x11
static const UInt8 UNIT_GUID[16] = {0x82, 0x06, 0x61, 0x63, 0x70, 0x50, 0xab, 0x49, 0xb8, 0xcc, 0xb3, 0x85, 0x5e, 0x8d, 0x22, 0x1d};
static const UInt8 IDLE[4] = {0x7a, 0x20, 0x00, 0xa7}, PRESSED[4] = {0x7a, 0x20, 0x01, 0xa7};

typedef struct {
  IOUSBDeviceInterface320 **dev;
  IOUSBInterfaceInterface300 **control;
  UInt16 index; // unit and interface number, as the requests want it
} Scanner;

static void say(const char *word) { puts(word); fflush(stdout); }

/** Waits; ends the program when the app has closed our input. */
static void rest(int ms) {
  struct pollfd in = {STDIN_FILENO, POLLIN, 0};
  char buf[64];
  if (poll(&in, 1, ms) > 0 && read(STDIN_FILENO, buf, sizeof buf) <= 0) _exit(0);
}

static void *plugIn(io_service_t service, CFUUIDRef client, CFUUIDRef wanted) {
  IOCFPlugInInterface **plug = NULL;
  SInt32 score;
  void *out = NULL;
  if (IOCreatePlugInInterfaceForService(service, client, kIOCFPlugInInterfaceID, &plug, &score) || !plug) return NULL;
  (*plug)->QueryInterface(plug, CFUUIDGetUUIDBytes(wanted), &out);
  (*plug)->Release(plug);
  return out;
}

static IOReturn ask(Scanner *s, UInt8 type, UInt8 request, UInt8 *value) {
  IOUSBDevRequestTO q = {type, request, PEDAL << 8, s->index, 4, value, 0, 500, 1000};
  return (*s->control)->ControlRequestTO(s->control, 0, &q);
}
static IOReturn readPedal(Scanner *s, UInt8 *value) { return ask(s, 0xA1, 0x81, value); }
static IOReturn clearPedal(Scanner *s) { UInt8 v[4]; memcpy(v, IDLE, 4); return ask(s, 0x21, 0x01, v); }

static void closeScanner(Scanner *s) {
  if (s->control) (*s->control)->Release(s->control);
  if (s->dev) (*s->dev)->Release(s->dev);
  memset(s, 0, sizeof *s);
}

/** Finds the control unit in the description of the device. */
static int findUnit(Scanner *s) {
  IOUSBConfigurationDescriptorPtr config = NULL;
  if ((*s->dev)->GetConfigurationDescriptorPtr(s->dev, 0, &config) || !config) return 0;
  const UInt8 *d = (const UInt8 *)config;
  int total = USBToHostWord(config->wTotalLength), number = -1;
  for (int i = 0; i + 2 < total && d[i] >= 2 && i + d[i] <= total; i += d[i]) {
    if (d[i + 1] == 0x04 && d[i] >= 9) number = d[i + 5] == 14 && d[i + 6] == 1 ? d[i + 2] : -1; // camera control interface
    if (number >= 0 && d[i + 1] == 0x24 && d[i + 2] == 0x06 && d[i] >= 20 && !memcmp(d + i + 4, UNIT_GUID, 16)) {
      s->index = (UInt16)(d[i + 3] << 8 | number);
      return 1;
    }
  }
  return 0;
}

static int openScanner(Scanner *s) {
  io_iterator_t devices, interfaces;
  io_service_t service;
  int ok = 0;
  if (IOServiceGetMatchingServices(MACH_PORT_NULL, IOServiceMatching("IOUSBHostDevice"), &devices)) return 0;
  while ((service = IOIteratorNext(devices))) {
    int vendor = 0;
    CFTypeRef n = ok ? NULL : IORegistryEntryCreateCFProperty(service, CFSTR("idVendor"), NULL, 0);
    if (n) { CFNumberGetValue(n, kCFNumberIntType, &vendor); CFRelease(n); }
    if (vendor == VENDOR && (s->dev = plugIn(service, kIOUSBDeviceUserClientTypeID, kIOUSBDeviceInterfaceID320))) {
      IOUSBFindInterfaceRequest camera = {14, 1, kIOUSBFindInterfaceDontCare, kIOUSBFindInterfaceDontCare};
      if (findUnit(s) && !(*s->dev)->CreateInterfaceIterator(s->dev, &camera, &interfaces)) {
        io_service_t i = IOIteratorNext(interfaces);
        if (i) { s->control = plugIn(i, kIOUSBInterfaceUserClientTypeID, kIOUSBInterfaceInterfaceID300); IOObjectRelease(i); }
        IOObjectRelease(interfaces);
      }
      UInt8 v[4] = {0};
      ok = s->control && !readPedal(s, v) && (!memcmp(v, IDLE, 4) || !memcmp(v, PRESSED, 4)) && !clearPedal(s);
      if (!ok) closeScanner(s);
    }
    IOObjectRelease(service);
  }
  IOObjectRelease(devices);
  return ok;
}

int main(void) {
  Scanner s = {0};
  say("looking");
  for (;;) {
    while (!openScanner(&s)) rest(1000);
    say("ready");
    for (int failed = 0; failed < 5;) {
      UInt8 v[4] = {0};
      rest(50);
      if (readPedal(&s, v)) { failed++; continue; }
      failed = 0;
      if (!memcmp(v, PRESSED, 4)) { clearPedal(&s); say("press"); }
    }
    closeScanner(&s);
    say("lost");
  }
}
