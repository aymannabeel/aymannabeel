# driver.sys — kdmapper kernel driver skeleton

A minimal Windows x64 kernel driver designed to be loaded via [kdmapper](https://github.com/TheCruZ/kdmapper).

## How kdmapper loading differs from standard drivers

| | Standard | kdmapper (manual map) |
|---|---|---|
| Entry point args | `DRIVER_OBJECT*`, `UNICODE_STRING*` | `PVOID base`, `DWORD64 size` |
| DSE bypass | Signed cert required | Exploits iqvw64e.sys |
| Driver object | Created by OS | None |
| Unload | `DriverObject->DriverUnload` | Manual / never |

## Building

Requirements: Visual Studio 2022 + Windows Driver Kit (WDK) 10

```
Open driver.sln in Visual Studio
Build → Release | x64
Output: bin\x64\Release\driver.sys
```

## Loading

```
kdmapper.exe driver.sys
```

## Structure

```
driver/
  include/driver.h   — types and declarations
  src/driver.cpp     — DriverEntry + logic
  driver.vcxproj     — WDK project
  driver.sln         — solution file
```
