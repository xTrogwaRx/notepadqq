import ctypes as C,sys
from PIL import Image
class XI(C.Structure):
 _fields_=[('width',C.c_int),('height',C.c_int),('xoffset',C.c_int),('format',C.c_int),('data',C.c_void_p),('byte_order',C.c_int),('bitmap_unit',C.c_int),('bitmap_bit_order',C.c_int),('bitmap_pad',C.c_int),('depth',C.c_int),('bytes_per_line',C.c_int),('bits_per_pixel',C.c_int),('red_mask',C.c_ulong),('green_mask',C.c_ulong),('blue_mask',C.c_ulong)]
x=C.CDLL('libX11.so.6');x.XOpenDisplay.restype=C.c_void_p;d=x.XOpenDisplay(None)
x.XGetImage.argtypes=[C.c_void_p,C.c_ulong,C.c_int,C.c_int,C.c_uint,C.c_uint,C.c_ulong,C.c_int];x.XGetImage.restype=C.POINTER(XI)
i=x.XGetImage(d,int(sys.argv[1],0),int(sys.argv[5]) if len(sys.argv)>5 else 0,int(sys.argv[6]) if len(sys.argv)>6 else 0,int(sys.argv[2]),int(sys.argv[3]),C.c_ulong(-1),2);h=i.contents
b=C.string_at(h.data,h.bytes_per_line*h.height)
Image.frombytes('RGB',(h.width,h.height),b,'raw','BGRX',h.bytes_per_line,1).save(sys.argv[4])
