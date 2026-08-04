#include "../include/driver.h"

// kdmapper maps the driver manually into kernel memory and calls
// DriverEntry directly. There is no DRIVER_OBJECT or registry path,
// so standard WDM setup (IoCreateDevice, symbolic links, etc.) must
// be done manually if needed.

VOID DriverUnload()
{
    DbgPrint("[driver] Unloading\n");
}

NTSTATUS DriverEntry(PVOID lpBaseAddress, DWORD64 dwSize)
{
    UNREFERENCED_PARAMETER(lpBaseAddress);
    UNREFERENCED_PARAMETER(dwSize);

    DbgPrint("[driver] Loaded at %p, size 0x%llX\n", lpBaseAddress, dwSize);

    // TODO: add your kernel-mode logic here

    return STATUS_SUCCESS;
}
