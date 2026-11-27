import argparse

from genius_scraper.sync import format_ts, sync_item_all, sync_item_track

DEFAULT_ITEM_ID = "diego-900--angel-mercado"


def main() -> None:
    parser = argparse.ArgumentParser(description="Sincroniza letras con audio usando Groq Whisper.")
    parser.add_argument("--item", type=str, default=DEFAULT_ITEM_ID, help="ID del ítem en la biblioteca")
    parser.add_argument("--track", type=int, default=None, help="Número de pista")
    parser.add_argument("--all", action="store_true", help="Sincroniza todas las pistas del ítem")
    parser.add_argument("--only-unsynced", action="store_true", help="Con --all, omite pistas ya sincronizadas")
    parser.add_argument("--start-track", type=int, default=1, help="Pista inicial al usar --all (por defecto 1)")
    parser.add_argument("--url", type=str, default=None, help="URL explícita de YouTube opcional")
    parser.add_argument("--force-download", action="store_true", help="Re-descargar el audio")
    parser.add_argument("--force-transcribe", action="store_true", help="Re-transcribir con Groq")
    args = parser.parse_args()

    if not args.all and args.track is None:
        parser.error("Debes indicar --track <n> o --all.")

    if args.all:
        result = sync_item_all(
            item_id=args.item,
            start_track=args.start_track,
            only_unsynced=args.only_unsynced,
            force_download=args.force_download,
            force_transcribe=args.force_transcribe,
        )
        summary = result.get("summary", [])
        errors = result.get("errors", [])
        print("\n" + "=" * 108)
        print(f"RESUMEN SINCRONIZACIÓN ({args.item})")
        print("=" * 108)
        print(f"{'#':>2} | {'Título':<24} | {'Dur':>6} | {'Anclados':>8} | {'P2':>3} | {'Conf':>5} | {'Anom':>4} | Canal / YouTube")
        print("-" * 108)
        for s in summary:
            t_short = (s["title"][:21] + "...") if len(s["title"]) > 24 else s["title"]
            ancl = f"{s['anchored_lines']}/{s['total_lines']}"
            print(
                f"{s['number']:2d} | {t_short:<24} | {format_ts(s['duration'])[:5]:>6} | "
                f"{ancl:>8} | {s['pass2_rescued']:3d} | {s['avg_conf']:.2f} | {s['anomalies']:4d} | "
                f"{s['channel']} — {s['yt_title']}"
            )
        if errors:
            print("\nPISTAS CON ERROR:")
            for e in errors:
                print(f"  {e['track']:02d}. {e['title']}: {e['error']}")
    else:
        sync_item_track(
            item_id=args.item,
            track_number=args.track,
            explicit_url=args.url,
            force_download=args.force_download,
            force_transcribe=args.force_transcribe,
        )


if __name__ == "__main__":
    main()
