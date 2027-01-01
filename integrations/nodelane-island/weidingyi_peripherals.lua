--[[
==IslandPlugin==
@id          undef-peripherals
@name        外设电量增强
@description 漫步者 HECATE 鼠标（2.4G/有线）与迈从 MCHOSE 键盘（2.4G/蓝牙）等无线外设电量监控，支持自定义设备名、低电提醒与手动刷新
@version     0.5.2
@author      Undef
@api         1
@min_host    0.4.15
@tags        设备 鼠标 键盘 电量
==/IslandPlugin==

==Settings==
[accent]
type = "color"
label = "图标强调色"
default = "#3D32F5"

[show_numbers]
type = "toggle"
label = "收起时显示百分比"
description = "在横排收起胶囊中于电量环旁显示百分比数字。"
default = true

[show_standby]
type = "toggle"
label = "展开卡显示休眠接收器"
description = "当 2.4G 接收器已插上但外设处于休眠或关机时，在展开卡片中保留提示行（收起胶囊仍保持清爽）。"
default = true

[refresh_interval]
type = "select"
label = "自动刷新间隔"
default = 30
options = [
    { value = 15, label = "15 秒" },
    { value = 30, label = "30 秒" },
    { value = 60, label = "1 分钟" },
    { value = 300, label = "5 分钟" },
]

[warning]
type = "slider"
label = "预警阈值"
description = "电量不高于此值时切换预警色并触发低电提示。"
default = 25
min = 5
max = 95
step = 1
unit = "%"
gte = "critical"

[critical]
type = "slider"
label = "告警阈值"
description = "电量不高于此值时切换告警色并触发高优提醒。"
default = 15
min = 1
max = 90
step = 1
unit = "%"
lte = "warning"

[battery_color]
type = "color"
label = "正常电量颜色"
default = "#30D158"

[warning_color]
type = "color"
label = "预警颜色"
default = "#FF9F0A"

[critical_color]
type = "color"
label = "告警颜色"
default = "#FF453A"

[notify_low]
type = "toggle"
label = "低电量弹窗提醒"
default = true

[mouse_name]
type = "text"
label = "漫步者鼠标别名（留空自动识别）"
default = ""

[keyboard_name]
type = "text"
label = "迈从键盘别名（留空自动识别）"
default = ""
==/Settings==

==Channels==
[battery]
label = "外设电量"
description = "常驻显示漫步者 HECATE 与迈从 MCHOSE 等 2.4G/蓝牙外设电量。"
kind = "activity"
resident = "always"

[battery_low]
label = "外设低电提醒"
description = "无线鼠标或键盘电量降至预警/告警阈值时提醒。"
kind = "alert"
level = "banner"
==/Channels==
]]

-- Protocol credits (open-source community references):
--   * BigTiger12688/BatteryHub (device-library/rules/35BB-D00B.json, 35BB-D00F.json, 35BB-D3FB.json, 41E4-2001.json, 41E4-2004.json)
--   * OpenMouse-Project/mouse-protocol (docs/hecate-g3m-pro.md, src/hecate/index.ts)
--   * battery-hub/battery-hub (src/main/hid/drivers/compx.js, output-report.ps1)

local p = require "island.presentation"
local ui = island.ui
local C = ui.color
local text_color = C.text
local bit = require "bit"
local band, bor, rshift = bit.band, bit.bor, bit.rshift

local has_ffi, ffi = pcall(require, "ffi")

local GLYPH_MOUSE = string.char(0xEE, 0xA5, 0xA2)
local GLYPH_KEYBOARD = string.char(0xEE, 0x9D, 0xA5)

local GRACE_SECONDS = 1800
local cfg = {}
local accent, charged, warning_c, critical_c, bolt_ink

local function apply_settings(src)
  for k, v in pairs(src or {}) do cfg[k] = v end
  accent = C.adaptive(cfg.accent or "#3D32F5")
  charged = C.adaptive(cfg.battery_color or "#30D158")
  warning_c = C.adaptive(cfg.warning_color or "#FF9F0A")
  critical_c = C.adaptive(cfg.critical_color or "#FF453A")
  bolt_ink = C.adaptive(cfg.battery_color or "#30D158", { usage = "icon" })
end
apply_settings(island.settings)

-- ---------------------------------------------------------------------------
-- Pure protocol codecs (also verified by unit tests without Win32 FFI)
-- ---------------------------------------------------------------------------
local MCHOSE_SIGNATURES = {
  ["3,0,0,0,2,28"]  = "MCHOSE G87",
  ["3,0,0,0,0,119"] = "MCHOSE K99",
  ["3,0,0,0,1,223"] = "MCHOSE K99 V2",
  ["3,0,0,0,1,50"]  = "MCHOSE G98",
  ["3,0,0,0,0,214"] = "MCHOSE X75",
  ["10,0,0,0,0,3"]  = "MCHOSE G98 Pro",
  ["3,0,0,0,1,198"] = "MCHOSE X75 V2",
  ["3,0,0,0,1,21"]  = "MCHOSE G75 Pro",
  ["10,0,0,0,0,24"] = "MCHOSE G98 V2",
  ["10,0,0,0,0,43"] = "MCHOSE UT98",
  ["10,0,0,0,0,1"]  = "MCHOSE Z75",
  ["10,0,0,0,0,9"]  = "MCHOSE Z75S",
  ["3,0,0,0,1,199"] = "MCHOSE KX75",
  ["3,0,0,0,1,116"] = "MCHOSE GX87",
  ["3,0,0,0,1,237"] = "MCHOSE GX87 V2",
  ["3,0,0,0,1,53"]  = "MCHOSE K87",
  ["3,0,0,0,3,53"]  = "MCHOSE G75 V2",
  ["10,0,0,0,0,52"] = "MCHOSE G87 V2",
}

local HECATE_KNOWN_NAMES = {
  [0xD00B] = "HECATE G5M Pro",
  [0xD00F] = "HECATE RX01",
  [0x706E] = "HECATE G3M Pro",
  [0x706B] = "HECATE G3M Pro",
}

local function parse_hecate_nordic_reply(bytes, len)
  if not bytes or len < 10 then return nil end
  if bytes[0] ~= 0x04 or bytes[3] ~= 0x1A then return nil end
  if bytes[5] ~= 0 or bytes[6] ~= 0 then return nil end
  local level = bytes[8]
  local code = bytes[9]
  if level < 1 or level > 100 or code > 2 then return nil end
  return {
    battery = level,
    charging = (code == 1 or code == 2),
  }
end

local function parse_hecate_compx_reply(bytes, len)
  if not bytes or len < 17 then return nil end
  if bytes[0] ~= 0x08 or bytes[1] ~= 0x04 or bytes[2] ~= 0x00 or bytes[5] ~= 0x01 then return nil end
  local level = bytes[6]
  if level < 1 or level > 100 then return nil end
  return {
    battery = level,
    charging = (bytes[7] == 1),
  }
end

local function parse_mchose_compx_reply(bytes, len)
  if not bytes or len < 20 or bytes[0] ~= 0x13 then return nil end
  local sum = 0
  for i = 0, 18 do sum = sum + bytes[i] end
  local checksum_ok = band(sum, 0xFF) == bytes[19]
  local bypass = (bytes[2] == 1 and bytes[3] == 0 and bytes[19] == 0)
  if not checksum_ok and not bypass then return nil end

  local cmd = band(bytes[1], 0x7F)
  -- Session reply (13 05) carries 6-byte keyboard model signature at [5..10]
  if cmd == 0x05 then
    local sig = string.format("%d,%d,%d,%d,%d,%d",
      bytes[5], bytes[6], bytes[7], bytes[8], bytes[9], bytes[10])
    return { ack = true, model = MCHOSE_SIGNATURES[sig] }
  end
  -- Battery query response: 13 4A 01 00 02 <level> <flags>
  if cmd == 0x4A and bytes[5] >= 1 and bytes[5] <= 100 then
    local flags = bytes[6]
    local charging = band(flags, 0xF0) == 0x10 and band(flags, 0x0F) == 0
    return { battery = bytes[5], charging = charging }
  end
  -- Asynchronous battery push: 13 0A 01 00 04 05 <level> <flags>
  if bytes[1] == 0x0A and bytes[2] == 0x01 and bytes[4] == 0x04 and bytes[5] == 0x05 then
    local level = bytes[6]
    if level >= 1 and level <= 100 then
      local flags = bytes[7]
      local charging = band(flags, 0xF0) == 0x10 and band(flags, 0x0F) == 0
      return { battery = level, charging = charging }
    end
  end
  -- Link-off push: 13 0A 01 00 04 02 00
  if bytes[1] == 0x0A and bytes[2] == 0x01 and bytes[4] == 0x04 and bytes[5] == 0x02 and bytes[6] == 0x00 then
    return { offline = true }
  end
  return nil
end

local function compx_kb_frame(cmd, arg)
  local out = {}
  for i = 0, 19 do out[i] = 0 end
  out[0] = 0x13
  out[1] = cmd
  out[2] = arg
  out[19] = band(out[0] + out[1] + out[2], 0xFF)
  return out
end

-- ---------------------------------------------------------------------------
-- Native Win32 HID + Bluetooth LE (CfgMgr32) backend via LuaJIT FFI
-- ---------------------------------------------------------------------------
local win_backend
if has_ffi and ffi.os == "Windows" then
  local ok_def = pcall(ffi.cdef, [[
    typedef struct {
      uint32_t Data1;
      uint16_t Data2;
      uint16_t Data3;
      uint8_t  Data4[8];
    } UP_GUID;

    typedef struct {
      uint32_t  cbSize;
      UP_GUID   InterfaceClassGuid;
      uint32_t  Flags;
      uintptr_t Reserved;
    } UP_SP_IF_DATA;

    typedef struct {
      uint32_t Size;
      uint16_t VendorID;
      uint16_t ProductID;
      uint16_t VersionNumber;
    } UP_HIDD_ATTR;

    typedef struct {
      uint16_t Usage;
      uint16_t UsagePage;
      uint16_t InputReportByteLength;
      uint16_t OutputReportByteLength;
      uint16_t FeatureReportByteLength;
      uint16_t Reserved[17];
      uint16_t NumberLinkCollectionNodes;
      uint16_t NumberInputButtonCaps;
      uint16_t NumberInputValueCaps;
      uint16_t NumberInputDataIndices;
      uint16_t NumberOutputButtonCaps;
      uint16_t NumberOutputValueCaps;
      uint16_t NumberOutputDataIndices;
      uint16_t NumberFeatureButtonCaps;
      uint16_t NumberFeatureValueCaps;
      uint16_t NumberFeatureDataIndices;
    } UP_HIDP_CAPS;

    typedef struct {
      uintptr_t Internal;
      uintptr_t InternalHigh;
      uint32_t  Offset;
      uint32_t  OffsetHigh;
      void     *hEvent;
    } UP_OVERLAPPED;

    typedef struct {
      UP_GUID  fmtid;
      uint32_t pid;
    } UP_DEVPROPKEY;

    void     HidD_GetHidGuid(UP_GUID *HidGuid);
    int      HidD_GetAttributes(void *HidDeviceObject, UP_HIDD_ATTR *Attributes);
    int      HidD_GetPreparsedData(void *HidDeviceObject, void **PreparsedData);
    int      HidD_FreePreparsedData(void *PreparsedData);
    int32_t  HidP_GetCaps(void *PreparsedData, UP_HIDP_CAPS *Capabilities);
    int      HidD_SetOutputReport(void *HidDeviceObject, const void *ReportBuffer, uint32_t ReportBufferLength);
    int      HidD_FlushQueue(void *HidDeviceObject);
    int      HidD_GetProductString(void *HidDeviceObject, uint16_t *Buffer, uint32_t BufferLength);

    void    *SetupDiGetClassDevsW(const UP_GUID *ClassGuid, const uint16_t *Enumerator, void *hwndParent, uint32_t Flags);
    int      SetupDiEnumDeviceInterfaces(void *DeviceInfoSet, void *DeviceInfoData, const UP_GUID *InterfaceClassGuid, uint32_t MemberIndex, UP_SP_IF_DATA *DeviceInterfaceData);
    int      SetupDiGetDeviceInterfaceDetailW(void *DeviceInfoSet, UP_SP_IF_DATA *DeviceInterfaceData, void *DeviceInterfaceDetailData, uint32_t DeviceInterfaceDetailDataSize, uint32_t *RequiredSize, void *DeviceInfoData);
    int      SetupDiDestroyDeviceInfoList(void *DeviceInfoSet);

    void    *CreateFileW(const uint16_t *lpFileName, uint32_t dwDesiredAccess, uint32_t dwShareMode, void *lpSecurityAttributes, uint32_t dwCreationDisposition, uint32_t dwFlagsAndAttributes, void *hTemplateFile);
    int      ReadFile(void *hFile, void *lpBuffer, uint32_t nNumberOfBytesToRead, uint32_t *lpNumberOfBytesRead, UP_OVERLAPPED *lpOverlapped);
    int      WriteFile(void *hFile, const void *lpBuffer, uint32_t nNumberOfBytesToWrite, uint32_t *lpNumberOfBytesWritten, UP_OVERLAPPED *lpOverlapped);
    int      CloseHandle(void *hObject);
    void    *CreateEventW(void *lpEventAttributes, int bManualReset, int bInitialState, const uint16_t *lpName);
    int      ResetEvent(void *hEvent);
    uint32_t WaitForSingleObject(void *hHandle, uint32_t dwMilliseconds);
    int      GetOverlappedResult(void *hFile, UP_OVERLAPPED *lpOverlapped, uint32_t *lpNumberOfBytesTransferred, int bWait);
    int      CancelIoEx(void *hFile, UP_OVERLAPPED *lpOverlapped);
    uint32_t GetLastError(void);
    int      WideCharToMultiByte(uint32_t CodePage, uint32_t dwFlags, const uint16_t *lpWideCharStr, int cchWideChar, char *lpMultiByteStr, int cbMultiByte, const char *lpDefaultChar, int *lpUsedDefaultChar);
    int      MultiByteToWideChar(uint32_t CodePage, uint32_t dwFlags, const char *lpMultiByteStr, int cbMultiByte, uint16_t *lpWideCharStr, int cchWideChar);

    uint32_t CM_Get_Device_ID_List_SizeW(uint32_t *pulLen, const uint16_t *pszFilter, uint32_t ulFlags);
    uint32_t CM_Get_Device_ID_ListW(const uint16_t *pszFilter, uint16_t *Buffer, uint32_t BufferLen, uint32_t ulFlags);
    uint32_t CM_Locate_DevNodeW(uint32_t *pdnDevInst, uint16_t *pDeviceID, uint32_t ulFlags);
    uint32_t CM_Get_DevNode_PropertyW(uint32_t dnDevInst, const UP_DEVPROPKEY *PropertyKey, uint32_t *PropertyType, uint8_t *PropertyBuffer, uint32_t *PropertyBufferSize, uint32_t ulFlags);
  ]])

  local ok_hid, hid = pcall(ffi.load, "hid")
  local ok_setup, setupapi = pcall(ffi.load, "setupapi")
  local ok_k32, k32 = pcall(ffi.load, "kernel32")
  local ok_cm, cfgmgr = pcall(ffi.load, "cfgmgr32")

  if ok_def and ok_hid and ok_setup and ok_k32 then
    local INVALID_HANDLE = ffi.cast("void*", -1)
    local is64 = ffi.abi("64bit")
    local ERROR_IO_PENDING = 997
    local WAIT_OBJECT_0 = 0
    local seq_counter = 0

    local function utf16_to_utf8(wptr, max_wchars)
      if wptr == nil then return "" end
      local len = 0
      while len < (max_wchars or 512) and wptr[len] ~= 0 do len = len + 1 end
      if len == 0 then return "" end
      local need = k32.WideCharToMultiByte(65001, 0, wptr, len, nil, 0, nil, nil)
      if need <= 0 then return "" end
      local out = ffi.new("char[?]", need)
      k32.WideCharToMultiByte(65001, 0, wptr, len, out, need, nil, nil)
      return ffi.string(out, need)
    end

    local function utf8_to_utf16(str)
      local need = k32.MultiByteToWideChar(65001, 0, str, #str, nil, 0)
      local buf = ffi.new("uint16_t[?]", need + 1)
      if need > 0 then
        k32.MultiByteToWideChar(65001, 0, str, #str, buf, need)
      end
      buf[need] = 0
      return buf
    end

    local function read_overlapped(handle, buf, len, timeout_ms)
      local ev = k32.CreateEventW(nil, 1, 0, nil)
      if ev == nil then return nil end
      local ov = ffi.new("UP_OVERLAPPED")
      ov.hEvent = ev
      local got = ffi.new("uint32_t[1]")
      local ok = k32.ReadFile(handle, buf, len, got, ov)
      local bytes_read = nil
      if ok ~= 0 then
        bytes_read = got[0]
      elseif k32.GetLastError() == ERROR_IO_PENDING then
        local w = k32.WaitForSingleObject(ev, timeout_ms)
        if w == WAIT_OBJECT_0 then
          if k32.GetOverlappedResult(handle, ov, got, 0) ~= 0 then
            bytes_read = got[0]
          end
        else
          k32.CancelIoEx(handle, ov)
          k32.GetOverlappedResult(handle, ov, got, 1)
        end
      end
      k32.CloseHandle(ev)
      return bytes_read
    end

    local function write_overlapped(handle, buf, len, timeout_ms)
      local ev = k32.CreateEventW(nil, 1, 0, nil)
      if ev == nil then return false end
      local ov = ffi.new("UP_OVERLAPPED")
      ov.hEvent = ev
      local written = ffi.new("uint32_t[1]")
      local ok = k32.WriteFile(handle, buf, len, written, ov)
      local success = false
      if ok ~= 0 then
        success = true
      elseif k32.GetLastError() == ERROR_IO_PENDING then
        local w = k32.WaitForSingleObject(ev, timeout_ms or 400)
        if w == WAIT_OBJECT_0 then
          success = k32.GetOverlappedResult(handle, ov, written, 0) ~= 0
        else
          k32.CancelIoEx(handle, ov)
          k32.GetOverlappedResult(handle, ov, written, 1)
        end
      end
      k32.CloseHandle(ev)
      return success
    end

    local function enumerate_target_hid()
      local guid = ffi.new("UP_GUID")
      hid.HidD_GetHidGuid(guid)
      local info = setupapi.SetupDiGetClassDevsW(guid, nil, nil, 0x12)
      if info == INVALID_HANDLE or info == nil then return {} end

      local found = {}
      local if_data = ffi.new("UP_SP_IF_DATA")
      if_data.cbSize = ffi.sizeof("UP_SP_IF_DATA")
      local detail_size = 2064
      local detail_buf = ffi.new("uint8_t[?]", detail_size)
      local req_size = ffi.new("uint32_t[1]")
      local attr = ffi.new("UP_HIDD_ATTR")
      attr.Size = ffi.sizeof("UP_HIDD_ATTR")
      local caps = ffi.new("UP_HIDP_CAPS")
      local pp = ffi.new("void*[1]")
      local prod_buf = ffi.new("uint16_t[128]")

      local idx = 0
      while setupapi.SetupDiEnumDeviceInterfaces(info, nil, guid, idx, if_data) ~= 0 do
        idx = idx + 1
        ffi.fill(detail_buf, detail_size, 0)
        ffi.cast("uint32_t*", detail_buf)[0] = is64 and 8 or 6
        if setupapi.SetupDiGetDeviceInterfaceDetailW(info, if_data, detail_buf, detail_size, req_size, nil) ~= 0 then
          local wpath = ffi.cast("uint16_t*", detail_buf + 4)
          local h = k32.CreateFileW(wpath, 0, 3, nil, 3, 0, nil)
          if h ~= INVALID_HANDLE and h ~= nil then
            if hid.HidD_GetAttributes(h, attr) ~= 0 then
              local vid, pid = attr.VendorID, attr.ProductID
              local matched_proto = nil
              if hid.HidD_GetPreparsedData(h, pp) ~= 0 then
                hid.HidP_GetCaps(pp[0], caps)
                hid.HidD_FreePreparsedData(pp[0])
                local up, u = caps.UsagePage, caps.Usage
                if (vid == 0x35BB or vid == 0x320F) and up == 0xFF1C and u == 0x0092
                   and caps.InputReportByteLength == 64 and caps.OutputReportByteLength == 64 then
                  matched_proto = "hecate_nordic"
                elseif vid == 0x35BB and pid >= 0xD3F8 and pid <= 0xD3FD
                   and up == 0xFF02 and u == 0x0002
                   and caps.InputReportByteLength == 17 and caps.OutputReportByteLength == 17 then
                  matched_proto = "hecate_compx"
                elseif ((vid == 0x41E4 and (pid == 0x2001 or pid == 0x2004))
                    or  (vid == 0x3554 and pid == 0xFA09)
                    or  (vid == 0x3837 and pid == 0x201B))
                   and up == 0xFF02 and u == 0x0002
                   and caps.InputReportByteLength == 20 and caps.OutputReportByteLength == 20 then
                  matched_proto = "mchose_compx"
                end
              end
              if matched_proto then
                local product = ""
                ffi.fill(prod_buf, 256, 0)
                if hid.HidD_GetProductString(h, prod_buf, 254) ~= 0 then
                  product = utf16_to_utf8(prod_buf, 127)
                end
                local path_utf8 = utf16_to_utf8(wpath, 1024)
                found[#found + 1] = {
                  proto = matched_proto,
                  vid = vid,
                  pid = pid,
                  product = product,
                  path = path_utf8,
                  wpath = utf8_to_utf16(path_utf8),
                }
              end
            end
            k32.CloseHandle(h)
          end
        end
      end
      setupapi.SetupDiDestroyDeviceInfoList(info)
      return found
    end

    local function query_hecate_nordic(entry)
      local h = k32.CreateFileW(entry.wpath, 0xC0000000, 3, nil, 3, 0x40000000, nil)
      if h == INVALID_HANDLE or h == nil then return nil end
      hid.HidD_FlushQueue(h)

      local req = ffi.new("uint8_t[64]")
      local rep = ffi.new("uint8_t[64]")
      local parsed = nil

      -- Variant 1: HECATE G5M Pro / RX01 (35BB:D00B / 35BB:D00F) sequence request
      for _ = 1, 2 do
        seq_counter = (seq_counter % 65534) + 1
        ffi.fill(req, 64, 0)
        req[0] = 0x04
        req[1] = band(seq_counter, 0xFF)
        req[2] = band(rshift(seq_counter, 8), 0xFF)
        req[3] = 0x1A
        req[4] = 0x02
        if write_overlapped(h, req, 64, 180) then
          local n = read_overlapped(h, rep, 64, 220)
          if n and n >= 10 then
            parsed = parse_hecate_nordic_reply(rep, n)
            if parsed then break end
          end
        end
      end

      -- Variant 2: HECATE G3M Pro (320F:706E/706B) OpenMouse checksum format (cmd=0x1A, len=6, sum=0x20)
      if not parsed and entry.vid == 0x320F then
        ffi.fill(req, 64, 0)
        req[0] = 0x04; req[1] = 0x20; req[2] = 0x00; req[3] = 0x1A; req[4] = 0x06
        if write_overlapped(h, req, 64, 180) then
          local n = read_overlapped(h, rep, 64, 220)
          if n and n >= 10 then
            parsed = parse_hecate_nordic_reply(rep, n)
          end
        end
      end

      k32.CloseHandle(h)
      return parsed
    end

    local function query_hecate_compx(entry)
      local h = k32.CreateFileW(entry.wpath, 0xC0000000, 3, nil, 3, 0x40000000, nil)
      if h == INVALID_HANDLE or h == nil then return nil end
      hid.HidD_FlushQueue(h)
      local req = ffi.new("uint8_t[17]")
      req[0] = 0x08; req[1] = 0x04; req[16] = 0x49
      local rep = ffi.new("uint8_t[17]")
      local parsed = nil
      if write_overlapped(h, req, 17, 180) then
        local n = read_overlapped(h, rep, 17, 220)
        if n and n >= 17 then
          parsed = parse_hecate_compx_reply(rep, n)
        end
      end
      k32.CloseHandle(h)
      return parsed
    end

    local mchose_cycle = 0
    local function query_mchose_compx(entry, manual)
      -- Keep read handle overlapped and control handle synchronous (HidD_SetOutputReport requires non-overlapped).
      local h_rw = k32.CreateFileW(entry.wpath, 0xC0000000, 3, nil, 3, 0x40000000, nil)
      if h_rw == INVALID_HANDLE or h_rw == nil then return nil end
      local h_ctrl = k32.CreateFileW(entry.wpath, 0xC0000000, 3, nil, 3, 0, nil)
      hid.HidD_FlushQueue(h_rw)

      local frames = {
        compx_kb_frame(0x05, 0x00),
        compx_kb_frame(0x4A, 0x00),
        compx_kb_frame(0x4A, 0x01),
      }
      local req = ffi.new("uint8_t[20]")
      local rep = ffi.new("uint8_t[20]")
      local detected_model = nil
      local battery_reading = nil

      local function run_pass(use_control)
        for _, f in ipairs(frames) do
          for i = 0, 19 do req[i] = f[i] end
          local sent
          if use_control then
            sent = (h_ctrl ~= INVALID_HANDLE and h_ctrl ~= nil) and (hid.HidD_SetOutputReport(h_ctrl, req, 20) ~= 0)
          else
            sent = write_overlapped(h_rw, req, 20, 120)
          end
          if sent then
            local n = read_overlapped(h_rw, rep, 20, 110)
            if n and n >= 20 then
              local parsed = parse_mchose_compx_reply(rep, n)
              if parsed then
                if parsed.model then detected_model = parsed.model end
                if parsed.battery or parsed.offline then
                  battery_reading = parsed
                  return true
                end
              end
            end
          end
        end
        return false
      end

      mchose_cycle = mchose_cycle + 1
      local prefer_ctrl = (mchose_cycle % 2 == 0)
      if not run_pass(prefer_ctrl) and manual then
        run_pass(not prefer_ctrl)
      end

      if h_ctrl ~= INVALID_HANDLE and h_ctrl ~= nil then k32.CloseHandle(h_ctrl) end
      k32.CloseHandle(h_rw)

      if battery_reading then
        battery_reading.model = detected_model
        return battery_reading
      end
      return detected_model and { model = detected_model } or nil
    end

    -- Read connected Bluetooth LE battery for MCHOSE / HECATE / Edifier devices via CfgMgr32
    local function scan_ble_peripherals()
      if not ok_cm then return {} end
      local needed = ffi.new("uint32_t[1]")
      -- CM_GETIDLIST_FILTER_PRESENT = 0x100
      if cfgmgr.CM_Get_Device_ID_List_SizeW(needed, nil, 0x100) ~= 0 or needed[0] < 4 then
        return {}
      end
      local list = ffi.new("uint16_t[?]", needed[0])
      if cfgmgr.CM_Get_Device_ID_ListW(nil, list, needed[0], 0x100) ~= 0 then
        return {}
      end

      local function make_key(d1, d2, d3, b0, b1, b2, b3, b4, b5, b6, b7, prop_id)
        local k = ffi.new("UP_DEVPROPKEY")
        k.fmtid.Data1 = d1; k.fmtid.Data2 = d2; k.fmtid.Data3 = d3
        k.fmtid.Data4[0] = b0; k.fmtid.Data4[1] = b1; k.fmtid.Data4[2] = b2; k.fmtid.Data4[3] = b3
        k.fmtid.Data4[4] = b4; k.fmtid.Data4[5] = b5; k.fmtid.Data4[6] = b6; k.fmtid.Data4[7] = b7
        k.pid = prop_id
        return k
      end

      -- DEVPKEY_Bluetooth_Battery {104EA319-6EE2-4701-BD47-8DDBF425BBE5}, 2
      local KEY_BATT = make_key(0x104EA319, 0x6EE2, 0x4701, 0xBD, 0x47, 0x8D, 0xDB, 0xF4, 0x25, 0xBB, 0xE5, 2)
      -- DEVPKEY_Device_IsConnected {83DA6326-97A6-4088-9453-A1923F573B29}, 15
      local KEY_CONN = make_key(0x83DA6326, 0x97A6, 0x4088, 0x94, 0x53, 0xA1, 0x92, 0x3F, 0x57, 0x3B, 0x29, 15)
      -- DEVPKEY_Device_FriendlyName {A45C254E-DF1C-4EFD-8020-67D146A850E0}, 14
      local KEY_NAME = make_key(0xA45C254E, 0xDF1C, 0x4EFD, 0x80, 0x20, 0x67, 0xD1, 0x46, 0xA8, 0x50, 0xE0, 14)

      local results = {}
      local dn = ffi.new("uint32_t[1]")
      local ptype = ffi.new("uint32_t[1]")
      local sz = ffi.new("uint32_t[1]")
      local bbuf = ffi.new("uint8_t[16]")
      local nbuf = ffi.new("uint8_t[256]")

      local pos = 0
      local total = needed[0]
      while pos < total and list[pos] ~= 0 do
        local start = pos
        while pos < total and list[pos] ~= 0 do pos = pos + 1 end
        local id_str = utf16_to_utf8(list + start, pos - start)
        pos = pos + 1
        if id_str:sub(1, 10) == "BTHLE\\DEV_" then
          if cfgmgr.CM_Locate_DevNodeW(dn, list + start, 0) == 0 then
            sz[0] = 16
            local rc_conn = cfgmgr.CM_Get_DevNode_PropertyW(dn[0], KEY_CONN, ptype, bbuf, sz, 0)
            local connected = (rc_conn == 0 and bbuf[0] ~= 0)
            if connected then
              sz[0] = 16
              local rc_batt = cfgmgr.CM_Get_DevNode_PropertyW(dn[0], KEY_BATT, ptype, bbuf, sz, 0)
              if rc_batt == 0 and bbuf[0] <= 100 then
                local level = bbuf[0]
                sz[0] = 254
                local name = ""
                if cfgmgr.CM_Get_DevNode_PropertyW(dn[0], KEY_NAME, ptype, nbuf, sz, 0) == 0 then
                  name = utf16_to_utf8(ffi.cast("uint16_t*", nbuf), 126)
                end
                local low = name:lower()
                local kind = nil
                if low:find("k99", 1, true) or low:find("mchose", 1, true) or low:find("g87", 1, true)
                   or low:find("g98", 1, true) or low:find("g75", 1, true) or low:find("x75", 1, true) then
                  kind = "keyboard"
                elseif low:find("hecate", 1, true) or low:find("g5m", 1, true) or low:find("g3m", 1, true) then
                  kind = "mouse"
                end
                if kind then
                  results[#results + 1] = {
                    id = "ble:" .. id_str,
                    kind = kind,
                    name = name ~= "" and name or (kind == "keyboard" and "MCHOSE 蓝牙键盘" or "HECATE 蓝牙鼠标"),
                    via = "蓝牙 5.0",
                    battery = level,
                    charging = false,
                    online = true,
                  }
                end
              end
            end
          end
        end
      end
      return results
    end

    win_backend = {
      scan = function(manual)
        local out = {}
        local hid_list = enumerate_target_hid()
        for _, entry in ipairs(hid_list) do
          local key = string.format("hid:%04X:%04X", entry.vid, entry.pid)
          if entry.proto == "hecate_nordic" or entry.proto == "hecate_compx" then
            local reading = (entry.proto == "hecate_nordic")
              and query_hecate_nordic(entry)
              or  query_hecate_compx(entry)
            local fallback_name = (entry.product ~= "" and entry.product)
              or HECATE_KNOWN_NAMES[entry.pid]
              or "HECATE 无线鼠标"
            out[#out + 1] = {
              id = key,
              kind = "mouse",
              name = fallback_name,
              via = (entry.pid == 0x706B) and "USB 有线" or "2.4G 无线",
              battery = reading and reading.battery or nil,
              charging = reading and reading.charging or false,
              online = reading ~= nil and reading.battery ~= nil,
            }
          elseif entry.proto == "mchose_compx" then
            local reading = query_mchose_compx(entry, manual)
            local fallback_name = (reading and reading.model)
              or (entry.product ~= "" and entry.product ~= "MCHOSE 2.4G Wireless" and entry.product)
              or "MCHOSE 无线键盘"
            out[#out + 1] = {
              id = key,
              kind = "keyboard",
              name = fallback_name,
              via = "2.4G 无线",
              battery = reading and reading.battery or nil,
              charging = reading and reading.charging or false,
              online = reading ~= nil and reading.battery ~= nil and not reading.offline,
            }
          end
        end
        for _, ble in ipairs(scan_ble_peripherals()) do
          out[#out + 1] = ble
        end
        return out
      end,
    }
  end
end

-- ---------------------------------------------------------------------------
-- State management (grace cache, deduplication, low-battery alert tracking)
-- ---------------------------------------------------------------------------
local last_seen = {}   -- id -> { battery, charging, name, at }
local alerted = {}     -- id -> "warning" | "critical"
local low_handles = {} -- id -> alert handle
local current_devices = {}
local refreshing = false
local poll_handle = nil
local init_timer = nil
local battery_act = nil

local function custom_name_for(dev)
  if dev.kind == "mouse" and type(cfg.mouse_name) == "string" and cfg.mouse_name:find("%S") then
    return cfg.mouse_name:gsub("^%s+", ""):gsub("%s+$", "")
  end
  if dev.kind == "keyboard" and type(cfg.keyboard_name) == "string" and cfg.keyboard_name:find("%S") then
    return cfg.keyboard_name:gsub("^%s+", ""):gsub("%s+$", "")
  end
  return dev.name
end

local function battery_tone(level)
  if not level then return text_color.secondary end
  if level <= (cfg.critical or 15) then return critical_c end
  if level <= (cfg.warning or 25) then return warning_c end
  return charged
end

local function icon_glyph(kind)
  return kind == "keyboard" and GLYPH_KEYBOARD or GLYPH_MOUSE
end

local function bolt(key, small)
  return ui.zstack {
    key = key,
    surface = "neutral",
    ui.canvas(small and 10 or 12, small and 12 or 16, function(g)
      g:fill(small and {{6.5, 1}, {1, 7}, {4.5, 7}, {3.5, 12}, {9, 5}, {5.5, 5}}
        or {{8, 0}, {0, 9}, {5, 9}, {4, 16}, {12, 6}, {7, 6}}, { color = bolt_ink })
    end),
  }
end

local function compact_ring(item)
  local id = item.id
  local glyph = ui.symbol(icon_glyph(item.kind), {
    key = "icon:" .. id,
    size = item.battery and 12 or 15,
    color = accent,
  })
  local badge = glyph
  if item.battery then
    badge = ui.ring(item.battery / 100, {
      key = "ring:" .. id,
      frame = { w = 22, h = 22 },
      width = 3,
      color = battery_tone(item.battery),
      cap = "round",
      center = glyph,
    })
  else
    badge = ui.zstack { frame = { w = 22, h = 22 }, glyph }
  end
  if not item.charging then return badge end
  return ui.zstack { align = "end", badge, bolt("bolt:" .. id, true) }
end

local function device_row(item, height)
  local id = item.id
  local level = item.battery
  local side = math.min(height - 8, 38)
  local glyph = ui.symbol(icon_glyph(item.kind), {
    key = "icon:" .. id,
    size = side * 0.56,
    color = level and accent or text_color.secondary,
  })
  local leading = level and ui.ring(level / 100, {
    key = "ring:" .. id,
    frame = { w = side, h = side },
    width = 3,
    color = battery_tone(level),
    cap = "round",
    center = glyph,
  }) or ui.zstack { frame = { w = side, h = side }, glyph }

  local sub_parts = { item.via }
  if item.charging then
    sub_parts[2] = { text = " · 充电中", color = charged }
  elseif not item.online and level then
    sub_parts[2] = { text = " · 休眠（缓存）", color = text_color.secondary }
  elseif not level then
    sub_parts[2] = { text = " · 休眠 / 待唤醒", color = text_color.secondary }
  end

  local reading_items = { spacing = 5, frame = { w = "fit" }, shrink = false }
  if item.charging then
    reading_items[#reading_items + 1] = bolt("bolt:" .. id, false)
  end
  reading_items[#reading_items + 1] = ui.text(
    level and (level .. "%") or "--",
    {
      key = "battery:" .. id,
      style = level and "kpi" or "label",
      color = level and battery_tone(level) or text_color.secondary,
      transition = "numeric",
    }
  )

  return ui.zstack {
    key = "row:" .. id,
    frame = { w = "fill", h = height },
    ui.canvas(340, height, function(g)
      g:rect(0, 0, 340, height, {
        corner = 13,
        color = item.charging and (cfg.battery_color or "#30D158") or p.color.primary,
      })
    end, { frame = { w = "fill", h = height }, opacity = item.charging and 0.11 or 0.08 }),
    ui.hstack {
      spacing = 10,
      padding = { left = 10, right = 14 },
      frame = { w = "fill" },
      leading,
      ui.vstack {
        align = "start",
        spacing = 1,
        frame = { w = "fill" },
        ui.text(item.display_name, {
          key = "row:name:" .. id,
          style = "title",
          frame = { w = "fill" },
          scroll = { mode = "bounce", speed = 24, delay_ms = 1200 },
        }),
        ui.text(sub_parts, {
          key = "row:sub:" .. id,
          style = "caption",
          color = text_color.secondary,
        }),
      },
      ui.hstack(reading_items),
    },
  }
end

local trigger_poll

local function build_views(state)
  local items = state and state.devices or {}
  local is_refreshing = state and state.refreshing == true
  local active = {}
  local visible = {}
  for _, item in ipairs(items) do
    if item.battery ~= nil then
      active[#active + 1] = item
      visible[#visible + 1] = item
    elseif cfg.show_standby ~= false then
      visible[#visible + 1] = item
    end
  end

  if #visible == 0 then
    local icon = ui.symbol(GLYPH_MOUSE, { key = "icon:empty", color = accent })
    return {
      compact = { leading = icon },
      minimal = icon,
      expanded = { size = "s", leading = icon, center = p.titles("外设电量", "未检测到支持的外设") },
    }
  end

  -- Compact capsule prioritizes devices with real live/cached battery readings
  local compact_list = #active > 0 and active or visible
  local row = { spacing = 5, frame = { w = "fit" } }
  local vertical = { spacing = 4, align = "center" }
  local show_limit = math.min(#compact_list, 2)
  for i = 1, show_limit do
    local item = compact_list[i]
    local ring = compact_ring(item)
    vertical[i] = ring
    row[i] = ui.hstack {
      spacing = 3,
      frame = { w = "fit" },
      ring,
      (cfg.show_numbers ~= false and item.battery) and ui.text(item.battery .. "%", {
        key = "battery:" .. item.id,
        style = show_limit >= 2 and "caption" or "label",
        color = battery_tone(item.battery),
        transition = "numeric",
      }) or nil,
    }
  end

  local row_h = (#visible <= 1 and 64) or (#visible == 2 and 58) or (#visible == 3 and 50) or 42
  local rows = { key = "peripherals:list", spacing = 6, frame = { w = "fill" } }
  for i = 1, math.min(#visible, 4) do
    rows[#rows + 1] = device_row(visible[i], row_h)
  end

  local refresh_btn = ui.button(ui.symbol("Refresh", { size = 16 }), function()
    if not refreshing then trigger_poll(true) end
  end, {
    key = "refresh",
    accessible_name = "刷新外设电量",
    frame = { w = 32, h = 32 },
    shrink = false,
    loading = is_refreshing,
  })
  local trailing_btns = { spacing = 6, frame = { w = "fit" }, refresh_btn }
  if type(island.open_settings) == "function" then
    trailing_btns[2] = ui.button(ui.symbol("Settings", { size = 16 }), island.open_settings, {
      key = "settings",
      accessible_name = "外设设置",
      frame = { w = 32, h = 32 },
      shrink = false,
    })
  end

  local size = (#visible <= 1 and "m") or (#visible == 2 and "l") or "xl"
  return {
    active = true,
    compact = {
      leading = ui.hstack(row),
      vertical = ui.vstack(vertical),
    },
    minimal = vertical[1],
    expanded = {
      size = size,
      header_height = 32,
      leading = ui.text("外设电量", { style = "subtitle", color = text_color.primary }),
      center = ui.text(#active .. " 台在线", {
        key = "header:count",
        style = "label",
        color = text_color.secondary,
      }),
      trailing = ui.hstack(trailing_btns),
      bottom = ui.vstack(rows),
    },
  }
end

local function dismiss_low(id)
  local h = low_handles[id]
  if h then
    low_handles[id] = nil
    pcall(function() h:dismiss() end)
  end
end

local function maybe_alert_low(items)
  if cfg.notify_low == false then return end
  local warn_t = cfg.warning or 25
  local crit_t = cfg.critical or 15
  for _, item in ipairs(items) do
    local lvl = item.battery
    if lvl and not item.charging then
      local level_tag = (lvl <= crit_t and "critical") or (lvl <= warn_t and "warning") or nil
      if level_tag and alerted[item.id] ~= level_tag then
        alerted[item.id] = level_tag
        dismiss_low(item.id)
        local tone = level_tag == "critical" and critical_c or warning_c
        low_handles[item.id] = island.alert {
          id = "low:" .. item.id,
          channel = "battery_low",
          accent = tone,
          view = p.alert {
            size = "s",
            icon = "BatteryLow",
            color = tone,
            compact_title = true,
            title = item.display_name,
            subtitle = (level_tag == "critical" and "电量严重偏低" or "电量偏低") .. " · 剩余 " .. lvl .. "%",
            status = ui.text(lvl .. "%", { style = "metric", color = tone, transition = "numeric" }),
            trailing = ui.text(lvl .. "%", { style = "kpi", color = tone, transition = "numeric" }),
          },
          on_end = function() low_handles[item.id] = nil end,
        }
      elseif not level_tag then
        alerted[item.id] = nil
        dismiss_low(item.id)
      end
    elseif item.charging then
      alerted[item.id] = nil
      dismiss_low(item.id)
    end
  end
end

local function render_now()
  local has_visible = false
  for _, item in ipairs(current_devices) do
    if item.battery ~= nil or cfg.show_standby ~= false then
      has_visible = true
      break
    end
  end
  if not has_visible then
    if battery_act then
      battery_act:finish()
      battery_act = nil
    end
    return
  end
  local state = { devices = current_devices, refreshing = refreshing }
  if battery_act then
    battery_act:set(state)
  else
    battery_act = island.activity {
      id = "battery",
      channel = "battery",
      priority = 28,
      accent = accent,
      state = state,
      view = build_views,
    }
  end
end

local function process_scan(raw_list, now)
  local by_kind_online = {}
  for _, dev in ipairs(raw_list or {}) do
    if dev.online and dev.battery then
      by_kind_online[dev.kind] = true
    end
  end

  local out = {}
  for _, dev in ipairs(raw_list or {}) do
    -- If same keyboard/mouse is already live on Bluetooth, hide duplicate sleeping 2.4G receiver
    if not dev.online and dev.id:sub(1, 4) == "hid:" and by_kind_online[dev.kind] then
      -- skip duplicate dormant receiver
    else
      local cached = last_seen[dev.id]
      if dev.battery ~= nil then
        last_seen[dev.id] = {
          battery = dev.battery,
          charging = dev.charging,
          name = dev.name,
          at = now,
        }
      elseif cached and (now - cached.at) <= GRACE_SECONDS then
        dev.battery = cached.battery
        dev.charging = false
        if cached.name and (dev.name == "MCHOSE 无线键盘" or dev.name == "HECATE 无线鼠标") then
          dev.name = cached.name
        end
      end
      dev.display_name = custom_name_for(dev)
      out[#out + 1] = dev
    end
  end

  table.sort(out, function(a, b)
    if (a.battery ~= nil) ~= (b.battery ~= nil) then return a.battery ~= nil end
    if a.kind ~= b.kind then return a.kind == "mouse" end
    return a.display_name < b.display_name
  end)
  return out
end

trigger_poll = function(manual)
  if not win_backend then return end
  if manual then
    refreshing = true
    render_now()
  end
  local ok, raw = pcall(win_backend.scan, manual == true)
  refreshing = false
  if ok and type(raw) == "table" then
    current_devices = process_scan(raw, os.time())
    maybe_alert_low(current_devices)
    render_now()
  elseif manual then
    render_now()
  end
end

local function reschedule()
  if poll_handle then
    poll_handle:cancel()
    poll_handle = nil
  end
  local secs = tonumber(cfg.refresh_interval) or 30
  if secs < 15 then secs = 15 end
  poll_handle = island.every(secs * 1000, function()
    trigger_poll(false)
  end)
end

island.on("settings", function(next_settings)
  apply_settings(next_settings)
  for _, dev in ipairs(current_devices) do
    dev.display_name = custom_name_for(dev)
  end
  reschedule()
  render_now()
end)

island.on("unload", function()
  if init_timer then
    init_timer:cancel()
    init_timer = nil
  end
  if poll_handle then
    poll_handle:cancel()
    poll_handle = nil
  end
  for id in pairs(low_handles) do dismiss_low(id) end
  if battery_act then
    battery_act:finish()
    battery_act = nil
  end
end)

reschedule()
init_timer = island.after(400, function()
  init_timer = nil
  trigger_poll(false)
end)

-- Export pure parsers for automated LuaJIT verification
return {
  parse_hecate_nordic_reply = parse_hecate_nordic_reply,
  parse_hecate_compx_reply = parse_hecate_compx_reply,
  parse_mchose_compx_reply = parse_mchose_compx_reply,
  compx_kb_frame = compx_kb_frame,
  process_scan = process_scan,
}
