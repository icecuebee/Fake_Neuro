/*
 * Astra Pro 深度取帧小工具
 *
 * 作用：以固定频率把最新一帧深度图写到磁盘（原始 int16，毫米），
 *       并写一个很小的 meta json。本地服务读这两个文件就能回答
 *       “画面某个点距离多少毫米”。
 *
 * 为什么用文件而不是网络：C 里写个 HTTP 服务没必要，文件足够快（每秒十几次）。
 *
 * 编译：见 build.bat
 * 用法：depth_probe.exe <输出目录> [间隔毫秒]
 */

#include <astra/capi/astra.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <time.h>
#include <windows.h>

static void write_atomic(const char *path, const void *data, size_t len)
{
    char tmp[600];
    snprintf(tmp, sizeof(tmp), "%s.tmp", path);
    FILE *f = fopen(tmp, "wb");
    if (!f) return;
    fwrite(data, 1, len, f);
    fclose(f);
    MoveFileExA(tmp, path, MOVEFILE_REPLACE_EXISTING);
}

int main(int argc, char **argv)
{
    const char *outdir = argc > 1 ? argv[1] : ".";
    int interval = argc > 2 ? atoi(argv[2]) : 80;

    astra_initialize();

    astra_streamsetconnection_t sensor;
    if (astra_streamset_open("device/default", &sensor) != ASTRA_STATUS_SUCCESS)
    {
        printf("astra_streamset_open failed\n");
        return 1;
    }

    astra_reader_t reader;
    astra_reader_create(sensor, &reader);

    astra_depthstream_t depthStream;
    astra_reader_get_depthstream(reader, &depthStream);

    float hFov = 0, vFov = 0;
    astra_depthstream_get_hfov(depthStream, &hFov);
    astra_depthstream_get_vfov(depthStream, &vFov);
    printf("depth ready hFov=%.4f vFov=%.4f\n", hFov, vFov);

    astra_stream_start(depthStream);

    char binPath[600], metaPath[600];
    snprintf(binPath, sizeof(binPath), "%s\\depth.bin", outdir);
    snprintf(metaPath, sizeof(metaPath), "%s\\depth.json", outdir);

    int16_t *buf = NULL;
    size_t bufLen = 0;
    int16_t hfov_milli = (int16_t)(hFov * 1000.0f);
    int16_t vfov_milli = (int16_t)(vFov * 1000.0f);

    for (;;)
    {
        astra_temp_update();

        astra_reader_frame_t frame;
        if (astra_reader_open_frame(reader, 0, &frame) == ASTRA_STATUS_SUCCESS)
        {
            astra_depthframe_t depthFrame;
            if (astra_frame_get_depthframe(frame, &depthFrame) == ASTRA_STATUS_SUCCESS)
            {
                astra_image_metadata_t meta;
                astra_depthframe_get_metadata(depthFrame, &meta);

                size_t bytes = 0;
                astra_depthframe_get_data_byte_length(depthFrame, &bytes);
                if (bytes > bufLen)
                {
                    buf = (int16_t *)realloc(buf, bytes);
                    bufLen = bytes;
                }
                if (buf)
                {
                    astra_depthframe_copy_data(depthFrame, buf);

                    astra_frame_index_t idx = 0;
                    astra_depthframe_get_frameindex(depthFrame, &idx);

                    write_atomic(binPath, buf, bytes);

                    char json[320];
                    snprintf(json, sizeof(json),
                             "{\"w\":%d,\"h\":%d,\"frame\":%d,\"ts\":%lld,\"hfov\":%d,\"vfov\":%d}\n",
                             meta.width, meta.height, (int)idx,
                             (long long)time(NULL), (int)hfov_milli, (int)vfov_milli);
                    write_atomic(metaPath, json, strlen(json));
                }
            }
            astra_reader_close_frame(&frame);
        }

        Sleep((DWORD)interval);
    }

    /* 正常不会走到这里 */
    if (buf) free(buf);
    astra_reader_destroy(&reader);
    astra_streamset_close(&sensor);
    astra_terminate();
    return 0;
}
