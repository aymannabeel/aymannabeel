#pragma once
#include <ntdef.h>
#include <ntifs.h>
#include <ntddk.h>
#include <wdm.h>

// Entry point called by kdmapper
// Signature differs from standard DriverEntry — no DRIVER_OBJECT
NTSTATUS DriverEntry(PVOID lpBaseAddress, DWORD64 dwSize);

// Called to clean up before unloading (manual, not via IoDeleteDriver)
VOID DriverUnload();
