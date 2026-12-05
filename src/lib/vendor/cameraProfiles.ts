export type VendorCameraProfile = {
  id: string;
  label: string;
  match: string[];
  rtsp: Array<{ label: string; path: string }>;
  httpStream: Array<{ label: string; path: string }>;
  snapshot: Array<{ label: string; path: string }>;
};

export const VENDOR_CAMERA_PROFILES: VendorCameraProfile[] = [
  {
    id: "reolink",
    label: "Reolink",
    match: ["reolink", "bc streaming media"],
    rtsp: [
      { label: "RTSP Main H.264", path: "/h264Preview_01_main" },
      { label: "RTSP Sub H.264", path: "/h264Preview_01_sub" },
      { label: "RTSP Main", path: "/Preview_01_main" },
      { label: "RTSP Sub", path: "/Preview_01_sub" },
      { label: "RTSP Main H.265", path: "/h265Preview_01_main" },
      { label: "RTSP Sub H.265", path: "/h265Preview_01_sub" }
    ],
    httpStream: [
      { label: "HTTP FLV Main", path: "/flv?port=1935&app=bcs&stream=channel0_main.bcs" },
      { label: "HTTP FLV Sub", path: "/flv?port=1935&app=bcs&stream=channel0_ext.bcs" }
    ],
    snapshot: [
      { label: "Snapshot Main CGI", path: "/cgi-bin/api.cgi?cmd=Snap&channel=0&rs=onvifscanner" },
      { label: "Snapshot Sub CGI", path: "/cgi-bin/api.cgi?cmd=Snap&channel=0&rs=onvifscanner&width=640&height=480" },
      { label: "Snapshot Logical Main", path: "/cgi-bin/api.cgi?cmd=Snap&channel=1&iLogicChannel=1&snapType=main&rs=onvifscanner" },
      { label: "Snapshot Logical Sub", path: "/cgi-bin/api.cgi?cmd=Snap&channel=1&iLogicChannel=1&snapType=sub&rs=onvifscanner" }
    ]
  },
  {
    id: "hikvision",
    label: "Hikvision / HiLook / Annke ISAPI",
    match: ["hikvision", "hilook", "annke", "safire", "ezviz", "isapi", "ds-2cd", "ds-2de", "ds-2df"],
    rtsp: [
      { label: "RTSP Main", path: "/Streaming/Channels/101" },
      { label: "RTSP Sub", path: "/Streaming/Channels/102" },
      { label: "RTSP Main (Slash)", path: "/Streaming/Channels/101/" },
      { label: "RTSP Sub (Slash)", path: "/Streaming/Channels/102/" }
    ],
    httpStream: [
      { label: "HTTP Sub MJPEG (ISAPI)", path: "/ISAPI/Streaming/channels/102/httpPreview" },
      { label: "HTTP Sub MJPEG", path: "/Streaming/channels/102/httpPreview" },
      { label: "HTTP Legacy MJPEG", path: "/Streaming/channels/1/httppreview" }
    ],
    snapshot: [
      { label: "Snapshot Main (ISAPI 101)", path: "/ISAPI/Streaming/channels/101/picture" },
      { label: "Snapshot Sub (ISAPI 102)", path: "/ISAPI/Streaming/channels/102/picture" },
      { label: "Snapshot Main (ISAPI 1)", path: "/ISAPI/Streaming/channels/1/picture" },
      { label: "Snapshot Main", path: "/Streaming/channels/1/picture" },
      { label: "Snapshot Main 101", path: "/Streaming/channels/101/picture" }
    ]
  },
  {
    id: "dahua",
    label: "Dahua / Amcrest / Imou",
    match: ["dahua", "amcrest", "imou", "ipc-hdw", "ipc-hfw"],
    rtsp: [
      { label: "RTSP Main", path: "/cam/realmonitor?channel=1&subtype=0" },
      { label: "RTSP Sub", path: "/cam/realmonitor?channel=1&subtype=1" }
    ],
    httpStream: [
      { label: "HTTP MJPEG", path: "/cgi-bin/mjpg/video.cgi?channel=1&subtype=1" },
      { label: "HTTP MJPEG Main", path: "/cgi-bin/mjpg/video.cgi?channel=1&subtype=0" }
    ],
    snapshot: [
      { label: "Snapshot", path: "/cgi-bin/snapshot.cgi?channel=1" },
      { label: "Snapshot Sub", path: "/cgi-bin/snapshot.cgi?channel=1&subtype=1" }
    ]
  },
  {
    id: "uniview",
    label: "Uniview / Uniarch",
    match: ["uniview", "uniarch", "unv"],
    rtsp: [
      { label: "RTSP Main", path: "/media/video1" },
      { label: "RTSP Sub", path: "/media/video2" },
      { label: "RTSP Main Channel", path: "/unicast/c1/s1/live" },
      { label: "RTSP Sub Channel", path: "/unicast/c1/s2/live" }
    ],
    httpStream: [
      { label: "HTTP MJPEG", path: "/mjpeg" }
    ],
    snapshot: [
      { label: "Snapshot", path: "/images/snapshot.jpg" },
      { label: "Snapshot CGI", path: "/cgi-bin/snapshot.cgi" }
    ]
  },
  {
    id: "geutebrueck",
    label: "Geutebrück",
    match: ["geutebrueck", "geutebrück", "g-core", "geutebruck"],
    rtsp: [
      { label: "RTSP Main", path: "/media/video1" },
      { label: "RTSP Sub", path: "/media/video2" },
      { label: "RTSP Live", path: "/live" }
    ],
    httpStream: [
      { label: "HTTP MJPEG", path: "/mjpeg" }
    ],
    snapshot: [
      { label: "Snapshot", path: "/snapshot.jpg" },
      { label: "JPEG Image", path: "/image.jpg" }
    ]
  },
  {
    id: "axis",
    label: "Axis",
    match: ["axis"],
    rtsp: [
      { label: "RTSP Main", path: "/axis-media/media.amp" },
      { label: "RTSP H264", path: "/axis-media/media.amp?videocodec=h264" }
    ],
    httpStream: [
      { label: "HTTP MJPEG", path: "/axis-cgi/mjpg/video.cgi" }
    ],
    snapshot: [
      { label: "Snapshot", path: "/axis-cgi/jpg/image.cgi" }
    ]
  },
  {
    id: "foscam",
    label: "Foscam / Instar",
    match: ["foscam", "instar"],
    rtsp: [
      { label: "RTSP Main", path: "/videoMain" },
      { label: "RTSP Sub", path: "/videoSub" },
      { label: "RTSP Video", path: "/video" }
    ],
    httpStream: [
      { label: "HTTP MJPEG", path: "/videostream.cgi" }
    ],
    snapshot: [
      { label: "Snapshot CGI", path: "/snapshot.cgi" },
      { label: "Snapshot", path: "/snapPicture2" }
    ]
  },
  {
    id: "tapo",
    label: "TP-Link Tapo / VIGI",
    match: ["tapo", "tp-link", "vigi"],
    rtsp: [
      { label: "RTSP Main", path: "/stream1" },
      { label: "RTSP Sub", path: "/stream2" }
    ],
    httpStream: [],
    snapshot: [
      { label: "Snapshot", path: "/stream/snapshot.jpg" },
      { label: "Snapshot JPG", path: "/snapshot.jpg" }
    ]
  },
  {
    id: "dlink",
    label: "D-Link",
    match: ["dlink", "d-link", "dcs-", "alphapd"],
    rtsp: [
      { label: "RTSP Live 1", path: "/live1.sdp" },
      { label: "RTSP Live 2", path: "/live2.sdp" },
      { label: "RTSP Play 1", path: "/play1.sdp" },
      { label: "RTSP Play 2", path: "/play2.sdp" },
      { label: "RTSP Live 12", path: "/live12.sdp" }
    ],
    httpStream: [
      { label: "HTTP MJPEG", path: "/video/mjpg.cgi" },
      { label: "HTTP MJPEG Stream", path: "/mjpeg.cgi" },
      { label: "HTTP MJPEG Video", path: "/video.cgi" },
      { label: "HTTP MJPEG CGI", path: "/cgi/mjpg/mjpeg.cgi" }
    ],
    snapshot: [
      { label: "Snapshot JPEG", path: "/image/jpeg.cgi" },
      { label: "Snapshot CGI JPG", path: "/cgi/jpg/image.cgi" },
      { label: "Snapshot Video JPG", path: "/cgi-bin/video.jpg" },
      { label: "Snapshot Front", path: "/image/front.jpg" }
    ]
  },
  {
    id: "xiongmai",
    label: "Xiongmai / XMeye / NetSurveillance",
    match: ["xiongmai", "xmeye", "netsurveillance", "ipc", "hi35", "sofia", "besder", "hiseeu", "ctronics", "srihome", "anran", "zosi", "xm530", "h264"],
    rtsp: [
      { label: "RTSP Main (XMeye)", path: "/user=admin&password=&channel=1&stream=0.sdp?" },
      { label: "RTSP Sub (XMeye)", path: "/user=admin&password=&channel=1&stream=1.sdp?" },
      { label: "RTSP Live Ch0", path: "/live/ch0" },
      { label: "RTSP Stream 0", path: "/0" },
      { label: "RTSP Stream 11", path: "/11" }
    ],
    httpStream: [],
    snapshot: [
      { label: "Snapshot CGI Ch0", path: "/webcapture.jpg?command=snap&channel=0" },
      { label: "Snapshot CGI Ch1", path: "/webcapture.jpg?command=snap&channel=1" },
      { label: "Snapshot", path: "/snapshot.jpg" }
    ]
  },
  {
    id: "sonoff",
    label: "SONOFF / eWeLink",
    match: ["sonoff", "ewelink", "cams2", "cam-slim", "gk-200", "coolkit", "itead"],
    rtsp: [
      { label: "RTSP AV Stream Ch0", path: "/av_stream/ch0" },
      { label: "RTSP AV Stream Ch1", path: "/av_stream/ch1" },
      { label: "RTSP Live Ch00_0", path: "/live/ch00_0" }
    ],
    httpStream: [],
    snapshot: []
  },
  {
    id: "wansview",
    label: "Wansview / Galayou",
    match: ["wansview", "galayou", "xseries"],
    rtsp: [
      { label: "RTSP Live Ch0", path: "/live/ch0" },
      { label: "RTSP Live Ch1", path: "/live/ch1" }
    ],
    httpStream: [
      { label: "HTTP MJPEG", path: "/mjpeg/stream.cgi?chn=0" }
    ],
    snapshot: [
      { label: "Snapshot Ch0", path: "/mjpeg/snap.cgi?chn=0" },
      { label: "Snapshot Ch1", path: "/mjpeg/snap.cgi?chn=1" }
    ]
  },
  {
    id: "hisilicon",
    label: "HiSilicon / CamHi / JuanCloud",
    match: ["ipcam", "hisilicon", "camhi", "juan", "ja-a", "nvt"],
    rtsp: [
      { label: "RTSP Main 11", path: "/11" },
      { label: "RTSP Sub 12", path: "/12" },
      { label: "RTSP Live Ch00_0", path: "/live/ch00_0" },
      { label: "RTSP Live Ch00_1", path: "/live/ch00_1" }
    ],
    httpStream: [],
    snapshot: [
      { label: "Tmpfs Auto Snapshot", path: "/tmpfs/auto.jpg" },
      { label: "Tmpfs Snap Snapshot", path: "/tmpfs/snap.jpg" },
      { label: "Juan Net JPEG", path: "/cgi-bin/net_jpeg.cgi?ch=1" },
      { label: "Web CGI Snapshot", path: "/web/cgi-bin/hi3510/param.cgi?cmd=snap" }
    ]
  },
  {
    id: "generic",
    label: "Generic MJPEG/JPEG",
    match: [],
    rtsp: [
      { label: "RTSP stream1", path: "/stream1" },
      { label: "RTSP stream2", path: "/stream2" },
      { label: "RTSP h264", path: "/h264" },
      { label: "RTSP live", path: "/live" }
    ],
    httpStream: [
      { label: "HTTP MJPEG", path: "/video.mjpg" },
      { label: "HTTP MJPEG CGI", path: "/mjpeg.cgi" },
      { label: "HTTP MJPEG Stream", path: "/videostream.cgi" },
      { label: "HTTP MJPEG Image", path: "/img/video.mjpeg" },
      { label: "HTTP MJPEG Folder", path: "/cgi/mjpg/mjpeg.cgi" }
    ],
    snapshot: [
      { label: "Snapshot JPG", path: "/snapshot.jpg" },
      { label: "Image JPG", path: "/image.jpg" },
      { label: "JPEG Image CGI", path: "/jpg/image.jpg" },
      { label: "Snapshot CGI", path: "/snapshot.cgi" }
    ]
  }
];

export function orderedProfiles(manufacturer?: string, model?: string): VendorCameraProfile[] {
  const haystack = `${manufacturer ?? ""} ${model ?? ""}`.toLowerCase();
  const matched = VENDOR_CAMERA_PROFILES.filter(
    (p) => p.id !== "generic" && p.match.some((m) => haystack.includes(m))
  );
  const remaining = VENDOR_CAMERA_PROFILES.filter(
    (p) => !matched.includes(p) && p.id !== "generic"
  );
  const generic = VENDOR_CAMERA_PROFILES.find((p) => p.id === "generic");
  return generic ? [...matched, ...remaining, generic] : [...matched, ...remaining];
}
