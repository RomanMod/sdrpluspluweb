package org.sdrpp.web;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.os.Process;
import android.util.Base64;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "RtlUsb")
public class RtlUsbBridgePlugin extends Plugin {
    private static final String ACTION_USB_PERMISSION = "org.sdrpp.web.USB_PERMISSION";
    private static final int VID_REALTEK = 0x0bda;
    private static final int PID_RTL2838 = 0x2838;
    private static final int PID_RTL2832 = 0x2832;
    private static final int BULK_BUF_SIZE = 32768;

    private final Object usbLock = new Object();
    private UsbDevice activeDevice;
    private UsbInterface activeInterface;
    private UsbEndpoint bulkInEndpoint;
    private UsbDeviceConnection activeConnection;

    private final AtomicBoolean streamRunning = new AtomicBoolean(false);
    private ServerSocket wsServerSocket;
    private Socket wsClientSocket;
    private Thread streamThread;
    private BroadcastReceiver permissionReceiver;

    private boolean isSupportedRtl(UsbDevice dev) {
        if (dev == null) return false;
        int vid = dev.getVendorId();
        int pid = dev.getProductId();
        return vid == VID_REALTEK && (pid == PID_RTL2838 || pid == PID_RTL2832);
    }

    private JSObject deviceToJson(UsbManager mgr, UsbDevice dev) {
        JSObject obj = new JSObject();
        obj.put("deviceId", dev.getDeviceId());
        obj.put("vendorId", dev.getVendorId());
        obj.put("productId", dev.getProductId());
        String prod = dev.getProductName();
        String mfg = dev.getManufacturerName();
        obj.put("productName", prod != null ? prod : "RTL2832U");
        obj.put("manufacturerName", mfg != null ? mfg : "Realtek");
        String serial = "";
        try {
            if (mgr != null && mgr.hasPermission(dev)) {
                String s = dev.getSerialNumber();
                if (s != null) serial = s;
            }
        } catch (SecurityException ignored) {
            serial = "";
        }
        obj.put("serialNumber", serial);
        obj.put("hasPermission", mgr != null && mgr.hasPermission(dev));
        return obj;
    }

    private UsbDevice findTargetDevice(UsbManager mgr, Integer requestedId) {
        if (mgr == null) return null;
        HashMap<String, UsbDevice> map = mgr.getDeviceList();
        if (map == null || map.isEmpty()) return null;
        if (requestedId != null && requestedId >= 0) {
            for (UsbDevice d : map.values()) {
                if (d.getDeviceId() == requestedId && isSupportedRtl(d)) {
                    return d;
                }
            }
        }
        for (UsbDevice d : map.values()) {
            if (isSupportedRtl(d)) {
                return d;
            }
        }
        return null;
    }

    @PluginMethod
    public void listDevices(PluginCall call) {
        UsbManager mgr = (UsbManager) getContext().getSystemService(Context.USB_SERVICE);
        JSArray arr = new JSArray();
        if (mgr != null) {
            HashMap<String, UsbDevice> map = mgr.getDeviceList();
            if (map != null) {
                for (UsbDevice dev : map.values()) {
                    if (isSupportedRtl(dev)) {
                        arr.put(deviceToJson(mgr, dev));
                    }
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("devices", arr);
        call.resolve(ret);
    }

    @PluginMethod
    public void openDevice(PluginCall call) {
        UsbManager mgr = (UsbManager) getContext().getSystemService(Context.USB_SERVICE);
        if (mgr == null) {
            call.reject("USB Host service unavailable on this Android device.");
            return;
        }
        Integer reqId = call.getInt("deviceId");
        UsbDevice dev = findTargetDevice(mgr, reqId);
        if (dev == null) {
            call.reject("RTL-SDR USB устройство не найдено. Подключите приёмник через OTG-переходник.");
            return;
        }

        if (mgr.hasPermission(dev)) {
            finishOpenDevice(mgr, dev, call);
            return;
        }

        unregisterPermissionReceiver();
        Intent permIntent = new Intent(ACTION_USB_PERMISSION);
        permIntent.setPackage(getContext().getPackageName());
        int piFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0;
        PendingIntent pi = PendingIntent.getBroadcast(getContext(), 0, permIntent, piFlags);

        permissionReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (!ACTION_USB_PERMISSION.equals(intent.getAction())) return;
                unregisterPermissionReceiver();
                boolean granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false);
                UsbDevice extraDev = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                        ? intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice.class)
                        : intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
                UsbDevice target = extraDev != null ? extraDev : dev;
                if (granted) {
                    finishOpenDevice(mgr, target, call);
                } else {
                    call.reject("Доступ к USB устройству отклонён пользователем.");
                }
            }
        };

        ContextCompat.registerReceiver(
                getContext(),
                permissionReceiver,
                new IntentFilter(ACTION_USB_PERMISSION),
                ContextCompat.RECEIVER_NOT_EXPORTED
        );
        mgr.requestPermission(dev, pi);
    }

    private void unregisterPermissionReceiver() {
        if (permissionReceiver != null) {
            try {
                getContext().unregisterReceiver(permissionReceiver);
            } catch (Exception ignored) {
            }
            permissionReceiver = null;
        }
    }

    private void finishOpenDevice(UsbManager mgr, UsbDevice dev, PluginCall call) {
        stopInternalStream();
        synchronized (usbLock) {
            closeInternalLocked();
            if (dev.getInterfaceCount() <= 0) {
                call.reject("USB устройство не имеет интерфейсов.");
                return;
            }
            UsbInterface chosenIface = dev.getInterface(0);
            UsbEndpoint foundEp = null;
            for (int i = 0; i < dev.getInterfaceCount(); i++) {
                UsbInterface iface = dev.getInterface(i);
                for (int e = 0; e < iface.getEndpointCount(); e++) {
                    UsbEndpoint ep = iface.getEndpoint(e);
                    if (ep.getDirection() == UsbConstants.USB_DIR_IN
                            && ep.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK) {
                        chosenIface = iface;
                        foundEp = ep;
                        break;
                    }
                }
                if (foundEp != null) break;
            }
            if (foundEp == null) {
                call.reject("Не найден Bulk IN endpoint на RTL-SDR устройстве.");
                return;
            }
            UsbDeviceConnection conn = mgr.openDevice(dev);
            if (conn == null) {
                call.reject("Не удалось открыть USB соединение (openDevice вернул null).");
                return;
            }
            if (!conn.claimInterface(chosenIface, true)) {
                conn.close();
                call.reject("Не удалось захватить USB интерфейс (claimInterface).");
                return;
            }
            activeDevice = dev;
            activeInterface = chosenIface;
            bulkInEndpoint = foundEp;
            activeConnection = conn;
        }
        JSObject ret = deviceToJson(mgr, dev);
        ret.put("opened", true);
        call.resolve(ret);
    }

    private void closeInternalLocked() {
        if (activeConnection != null) {
            try {
                if (activeInterface != null) {
                    activeConnection.releaseInterface(activeInterface);
                }
            } catch (Exception ignored) {
            }
            try {
                activeConnection.close();
            } catch (Exception ignored) {
            }
        }
        activeConnection = null;
        activeInterface = null;
        bulkInEndpoint = null;
        activeDevice = null;
    }

    @PluginMethod
    public void closeDevice(PluginCall call) {
        stopInternalStream();
        synchronized (usbLock) {
            closeInternalLocked();
        }
        call.resolve();
    }

    private int buildRequestType(boolean isIn, String requestType, String recipient) {
        int dir = isIn ? UsbConstants.USB_DIR_IN : UsbConstants.USB_DIR_OUT;
        int typeBits = 0x40; // vendor
        if ("standard".equals(requestType)) typeBits = 0x00;
        else if ("class".equals(requestType)) typeBits = 0x20;
        int recBits = 0x00; // device
        if ("interface".equals(recipient)) recBits = 0x01;
        else if ("endpoint".equals(recipient)) recBits = 0x02;
        else if ("other".equals(recipient)) recBits = 0x03;
        return dir | typeBits | recBits;
    }

    @PluginMethod
    public void controlTransferOut(PluginCall call) {
        String reqTypeStr = call.getString("requestType", "vendor");
        String recipientStr = call.getString("recipient", "device");
        int request = call.getInt("request", 0);
        int value = call.getInt("value", 0);
        int index = call.getInt("index", 0);
        String b64 = call.getString("data", "");
        byte[] payload = (b64 != null && !b64.isEmpty())
                ? Base64.decode(b64, Base64.DEFAULT)
                : new byte[0];

        int bmReqType = buildRequestType(false, reqTypeStr, recipientStr);
        int rc;
        synchronized (usbLock) {
            if (activeConnection == null) {
                call.reject("USB устройство не открыто");
                return;
            }
            rc = activeConnection.controlTransfer(bmReqType, request, value, index, payload, payload.length, 2000);
        }
        JSObject ret = new JSObject();
        ret.put("status", rc >= 0 ? "ok" : "stall");
        ret.put("bytesWritten", rc);
        call.resolve(ret);
    }

    @PluginMethod
    public void controlTransferIn(PluginCall call) {
        String reqTypeStr = call.getString("requestType", "vendor");
        String recipientStr = call.getString("recipient", "device");
        int request = call.getInt("request", 0);
        int value = call.getInt("value", 0);
        int index = call.getInt("index", 0);
        int length = Math.max(0, Math.min(4096, call.getInt("length", 1)));

        byte[] buf = new byte[length];
        int bmReqType = buildRequestType(true, reqTypeStr, recipientStr);
        int rc;
        synchronized (usbLock) {
            if (activeConnection == null) {
                call.reject("USB устройство не открыто");
                return;
            }
            rc = activeConnection.controlTransfer(bmReqType, request, value, index, buf, length, 2000);
        }
        JSObject ret = new JSObject();
        ret.put("status", rc >= 0 ? "ok" : "stall");
        ret.put("data", rc > 0 ? Base64.encodeToString(buf, 0, rc, Base64.NO_WRAP) : "");
        call.resolve(ret);
    }

    @PluginMethod
    public void clearHalt(PluginCall call) {
        int ep = call.getInt("endpointNumber", 1) | 0x80;
        synchronized (usbLock) {
            if (activeConnection != null) {
                // Standard CLEAR_FEATURE (ENDPOINT_HALT = 0)
                activeConnection.controlTransfer(0x02, 0x01, 0, ep, null, 0, 500);
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void startStream(PluginCall call) {
        synchronized (usbLock) {
            if (activeConnection == null || bulkInEndpoint == null) {
                call.reject("USB устройство не открыто для потока IQ");
                return;
            }
        }
        stopInternalStream();
        try {
            ServerSocket srv = new ServerSocket(0, 2, InetAddress.getByName("127.0.0.1"));
            int port = srv.getLocalPort();
            wsServerSocket = srv;
            streamRunning.set(true);

            Thread t = new Thread(() -> runWsBulkLoop(srv), "RtlUsbIqStream");
            t.setPriority(Thread.MAX_PRIORITY);
            streamThread = t;
            t.start();

            JSObject ret = new JSObject();
            ret.put("wsUrl", "ws://127.0.0.1:" + port);
            call.resolve(ret);
        } catch (IOException e) {
            call.reject("Не удалось запустить локальный IQ поток: " + e.getMessage());
        }
    }

    @PluginMethod
    public void stopStream(PluginCall call) {
        stopInternalStream();
        call.resolve();
    }

    private void stopInternalStream() {
        streamRunning.set(false);
        if (wsClientSocket != null) {
            try {
                wsClientSocket.close();
            } catch (Exception ignored) {
            }
            wsClientSocket = null;
        }
        if (wsServerSocket != null) {
            try {
                wsServerSocket.close();
            } catch (Exception ignored) {
            }
            wsServerSocket = null;
        }
        if (streamThread != null) {
            try {
                streamThread.join(350);
            } catch (InterruptedException ignored) {
            }
            streamThread = null;
        }
    }

    private void runWsBulkLoop(ServerSocket srv) {
        try {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO);
        } catch (Exception ignored) {
        }
        Socket client = null;
        try {
            client = srv.accept();
            wsClientSocket = client;
            client.setTcpNoDelay(true);
            client.setSendBufferSize(BULK_BUF_SIZE * 4);

            BufferedReader reader = new BufferedReader(
                    new InputStreamReader(client.getInputStream(), StandardCharsets.US_ASCII));
            String wsKey = null;
            String line;
            while ((line = reader.readLine()) != null && !line.isEmpty()) {
                int colon = line.indexOf(':');
                if (colon > 0) {
                    String name = line.substring(0, colon).trim();
                    if ("Sec-WebSocket-Key".equalsIgnoreCase(name)) {
                        wsKey = line.substring(colon + 1).trim();
                    }
                }
            }
            if (wsKey == null) {
                client.close();
                return;
            }

            MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
            byte[] digest = sha1.digest((wsKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
                    .getBytes(StandardCharsets.US_ASCII));
            String accept = Base64.encodeToString(digest, Base64.NO_WRAP);

            OutputStream out = client.getOutputStream();
            String headers = "HTTP/1.1 101 Switching Protocols\r\n"
                    + "Upgrade: websocket\r\n"
                    + "Connection: Upgrade\r\n"
                    + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
            out.write(headers.getBytes(StandardCharsets.US_ASCII));
            out.flush();

            byte[] usbBuf = new byte[BULK_BUF_SIZE];
            byte[] frameHdr = new byte[10];

            while (streamRunning.get()) {
                UsbDeviceConnection conn = activeConnection;
                UsbEndpoint ep = bulkInEndpoint;
                if (conn == null || ep == null) break;

                int n = conn.bulkTransfer(ep, usbBuf, usbBuf.length, 1000);
                if (!streamRunning.get()) break;
                if (n > 0) {
                    int hdrLen;
                    frameHdr[0] = (byte) 0x82; // FIN + Binary frame
                    if (n <= 125) {
                        frameHdr[1] = (byte) n;
                        hdrLen = 2;
                    } else if (n <= 65535) {
                        frameHdr[1] = 126;
                        frameHdr[2] = (byte) ((n >> 8) & 0xff);
                        frameHdr[3] = (byte) (n & 0xff);
                        hdrLen = 4;
                    } else {
                        frameHdr[1] = 127;
                        frameHdr[2] = 0;
                        frameHdr[3] = 0;
                        frameHdr[4] = 0;
                        frameHdr[5] = 0;
                        frameHdr[6] = (byte) ((n >> 24) & 0xff);
                        frameHdr[7] = (byte) ((n >> 16) & 0xff);
                        frameHdr[8] = (byte) ((n >> 8) & 0xff);
                        frameHdr[9] = (byte) (n & 0xff);
                        hdrLen = 10;
                    }
                    out.write(frameHdr, 0, hdrLen);
                    out.write(usbBuf, 0, n);
                    out.flush();
                }
            }
        } catch (Exception ignored) {
        } finally {
            streamRunning.set(false);
            if (client != null) {
                try {
                    client.close();
                } catch (Exception ignored) {
                }
            }
            try {
                srv.close();
            } catch (Exception ignored) {
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        unregisterPermissionReceiver();
        stopInternalStream();
        synchronized (usbLock) {
            closeInternalLocked();
        }
        super.handleOnDestroy();
    }
}
