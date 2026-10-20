"""Standalone Streamlit analyzer for the Chrome extension's comment CSVs."""
import csv
import io
import json
import re

from vaderSentiment.vaderSentiment import SentimentIntensityAnalyzer

LABELS = ("Positive", "Negative", "Neutral")
IMAGE_LABELS = ("Unreviewed", "Ronaldo", "FIFA boy", "FIFA president", "Other")
NEGATIVE_TERMS = re.compile(r"\b(?:ronaldo|cristiano|cr7|fifa[\s_-]+boy|fifa[\s_-]+president|gianni[\s_-]+infantino|infantino)\b", re.I)


def media_fields(raw):
    try:
        media = json.loads(raw or "[]")
    except (ValueError, TypeError) as exc:
        raise ValueError("Invalid image metadata. Export the CSV again from the extension.") from exc
    if not isinstance(media, list) or any(not isinstance(item, dict) for item in media):
        raise ValueError("Invalid image metadata. Export the CSV again from the extension.")
    descriptions = "\n".join(str(item.get("description") or "") for item in media)
    urls = "\n".join(item["url"] for item in media if isinstance(item.get("url"), str) and item["url"].startswith("https://"))
    return {"Has media": bool(media), "Image description": descriptions, "Image URLs": urls, "Image label": "Unreviewed"}


def read_export(data):
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ValueError("The file must use UTF-8 encoding. Export it directly from the extension.") from exc
    csv.field_size_limit(10 * 1024 * 1024)
    try:
        reader = csv.DictReader(io.StringIO(text), strict=True)
        if not reader.fieldnames or "comment" not in reader.fieldnames:
            raise ValueError("Upload the extension's CSV, which must contain a comment column.")
        records = []
        for row in reader:
            comment = row.get("comment") or ""
            if row.get("comment_escaped", "").lower() == "true" and comment.startswith("'"):
                comment = comment[1:]
            fields = media_fields(row.get("media"))
            if not comment.strip() and not fields["Has media"]:
                continue
            records.append({
                "Comment ID": row.get("comment_id") or "",
                "Comment": comment,
                "Post": row.get("post_url") or "",
                **fields,
            })
        if not records:
            raise ValueError("The CSV contains no text or image comments.")
        return records
    except csv.Error as exc:
        raise ValueError("The CSV could not be read. Export it again without editing it in Excel.") from exc


def combine_exports(files):
    records, seen = [], {}
    removed = 0
    for data in files:
        for record in read_export(data):
            key = (record["Post"], record["Comment ID"])
            if record["Comment ID"] and key in seen:
                records[seen[key]] = record
                removed += 1
            else:
                if record["Comment ID"]:
                    seen[key] = len(records)
                records.append(record)
    return records, removed


def analyze(records):
    analyzer = SentimentIntensityAnalyzer()
    results = []
    for record in records:
        score = analyzer.polarity_scores(record["Comment"])["compound"] if record["Comment"].strip() else None
        image_label = record.get("Image label", "Unreviewed")
        # User-defined rules, not a claim about an image's objective sentiment.
        custom = NEGATIVE_TERMS.search(record["Comment"]) or (
            record.get("Has media") and (
                image_label in IMAGE_LABELS[1:4] or
                (image_label == "Unreviewed" and NEGATIVE_TERMS.search(record.get("Image description", "")))
            )
        )
        if custom:
            results.append({**record, "Sentiment": "Negative", "Score": score, "Reason": "Custom negative rule (text, image description, or manual image label)"})
            continue
        if record.get("Has media") and image_label == "Unreviewed":
            results.append({**record, "Sentiment": "Needs review", "Score": score, "Reason": "Image contents unknown; choose an image label"})
            continue
        if score is None:
            # Other images still need a human sentiment, not an invented text score.
            label = record.get("Manual sentiment", "Needs review")
            if label not in LABELS:
                label = "Needs review"
            results.append({**record, "Sentiment": label, "Score": None, "Reason": "Manual image sentiment" if label in LABELS else "Choose a manual sentiment for this image"})
            continue
        label = "Positive" if score >= .05 else "Negative" if score <= -.05 else "Neutral"
        results.append({**record, "Sentiment": label, "Score": score, "Reason": "VADER text score"})
    return results


def export_results(rows):
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=["Comment ID", "Comment", "Post", "Has media", "Image description", "Image URLs", "Image label", "Manual sentiment", "Sentiment", "Score", "Reason"])
    writer.writeheader()
    for row in rows:
        safe = dict(row)
        for key, value in safe.items():
            if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
                safe[key] = "'" + value
        writer.writerow(safe)
    return output.getvalue()


def main():
    import streamlit as st
    st.set_page_config(page_title="Messi · Comment sentiment", page_icon="⚽", layout="wide")
    st.caption("INSTAGRAM / COLLECTED COMMENTS")
    st.title("What are the fans saying?")
    st.write("Analyze the comments collected by your Chrome extension as positive, negative, or neutral.")
    st.info("English sentiment model: Spanish, other languages, sarcasm, and football slang may be misclassified. Scores are not confidence percentages.")
    st.caption("Your custom rules classify Ronaldo / Cristiano / CR7, FIFA boy, and FIFA president / Infantino text or image descriptions as Negative. Images are not visually recognized; review unlabeled images below.")
    with st.form("upload"):
        uploads = st.file_uploader("Upload exported comment CSV files", type=["csv"], accept_multiple_files=True)
        st.caption("You can combine multiple exports. Repeated comment IDs from the same post are counted once. No fixed comment-count limit; available memory and file-size limits still apply.")
        submitted = st.form_submit_button("Analyze collected comments", type="primary")
    if submitted:
        st.session_state.pop("extension_results", None)
        try:
            if not uploads:
                raise ValueError("Choose at least one CSV exported by the Chrome extension.")
            with st.spinner("Analyzing every supplied comment…"):
                records, duplicates = combine_exports([upload.getvalue() for upload in uploads])
                st.session_state.extension_results = {"rows": analyze(records), "duplicates": duplicates}
        except ValueError as exc:
            st.error(str(exc))
    if "extension_results" not in st.session_state:
        st.caption("In Chrome: open the post → Start the extension → load comments/replies → Export comments.csv.")
        return
    result = st.session_state.extension_results
    rows = result["rows"]
    media_indices = [index for index, row in enumerate(rows) if row.get("Has media")]
    if media_indices:
        with st.expander("Review image / GIF comments", expanded=any(row["Sentiment"] == "Needs review" for row in rows)):
            st.write("Use the image link or find the comment in Instagram, then select a label. Links may expire. Ronaldo, FIFA boy, and FIFA president labels count as Negative. For other image-only comments, choose a manual sentiment.")
            review = [{
                "Row": index,
                "Comment ID": rows[index]["Comment ID"],
                "Comment": rows[index]["Comment"],
                "Image description": rows[index].get("Image description", ""),
                "Image": rows[index].get("Image URLs", "").split("\n")[0],
                "Image label": rows[index].get("Image label", "Unreviewed"),
                "Manual sentiment": rows[index].get("Manual sentiment", "Needs review"),
            } for index in media_indices]
            with st.form("image_review"):
                edited = st.data_editor(review, hide_index=True, disabled=["Row", "Comment ID", "Comment", "Image description", "Image"],
                    column_config={
                        "Image": st.column_config.LinkColumn("Image", display_text="Open image"),
                        "Image label": st.column_config.SelectboxColumn(options=IMAGE_LABELS, required=True),
                        "Manual sentiment": st.column_config.SelectboxColumn(options=("Needs review", *LABELS), required=True),
                    })
                if st.form_submit_button("Apply image labels"):
                    for item in edited:
                        index = item["Row"]
                        rows[index]["Image label"] = item["Image label"]
                        rows[index]["Manual sentiment"] = item["Manual sentiment"]
                    result["rows"] = analyze(rows)
                    st.rerun()
    counts = {label: sum(row["Sentiment"] == label for row in rows) for label in LABELS}
    st.divider()
    st.warning("These results describe the collected comments. The extension cannot verify that Instagram exposed every comment or reply.")
    if result["duplicates"]:
        st.caption(f"Merged {result['duplicates']:,} repeated comment IDs across the uploaded files.")
    columns = st.columns(4)
    columns[0].metric("Collected comments", f"{len(rows):,}")
    for column, (label, count) in zip(columns[1:], counts.items()):
        column.metric(label, f"{count:,}")
        column.caption(f"{count / len(rows):.1%} of collected comments")
    pending = sum(row["Sentiment"] == "Needs review" for row in rows)
    if pending:
        st.warning(f"{pending:,} image comments need review and are excluded from positive/negative/neutral counts.")
    st.bar_chart([{"Sentiment": label, "Comments": count} for label, count in counts.items()], x="Sentiment", y="Comments", color="Sentiment")
    choices = [*LABELS, "Needs review"] if pending else list(LABELS)
    selected = st.multiselect("Show sentiments", choices, default=choices)
    st.dataframe([row for row in rows if row["Sentiment"] in selected], hide_index=True)
    st.download_button("Download all analyzed comments", export_results(rows), "messi_sentiment_results.csv", "text/csv")
    st.caption("Score is the VADER text score, not an image score. Custom negative rules override it. VADER thresholds: positive ≥ 0.05; negative ≤ −0.05; otherwise neutral.")


if __name__ == "__main__":
    main()
