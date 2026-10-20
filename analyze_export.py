"""Standalone Streamlit analyzer for the Chrome extension's comment CSVs."""
import csv
import io

from vaderSentiment.vaderSentiment import SentimentIntensityAnalyzer

LABELS = ("Positive", "Negative", "Neutral")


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
            if not comment.strip():
                continue
            records.append({
                "Comment ID": row.get("comment_id") or "",
                "Comment": comment,
                "Post": row.get("post_url") or "",
            })
        if not records:
            raise ValueError("The CSV contains no nonempty comments.")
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
        score = analyzer.polarity_scores(record["Comment"])["compound"]
        label = "Positive" if score >= .05 else "Negative" if score <= -.05 else "Neutral"
        results.append({**record, "Sentiment": label, "Score": score})
    return results


def export_results(rows):
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=["Comment ID", "Comment", "Post", "Sentiment", "Score"])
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
    counts = {label: sum(row["Sentiment"] == label for row in rows) for label in LABELS}
    st.divider()
    st.warning("These results describe the collected comments. The extension cannot verify that Instagram exposed every comment or reply.")
    if result["duplicates"]:
        st.caption(f"Merged {result['duplicates']:,} repeated comment IDs across the uploaded files.")
    columns = st.columns(4)
    columns[0].metric("Comments analyzed", f"{len(rows):,}")
    for column, (label, count) in zip(columns[1:], counts.items()):
        column.metric(label, f"{count:,}")
        column.caption(f"{count / len(rows):.1%} of collected comments")
    st.bar_chart([{"Sentiment": label, "Comments": count} for label, count in counts.items()], x="Sentiment", y="Comments", color="Sentiment")
    selected = st.multiselect("Show sentiments", list(LABELS), default=list(LABELS))
    st.dataframe([row for row in rows if row["Sentiment"] in selected], hide_index=True)
    st.download_button("Download all analyzed comments", export_results(rows), "messi_sentiment_results.csv", "text/csv")
    st.caption("VADER thresholds: positive ≥ 0.05; negative ≤ −0.05; otherwise neutral.")


if __name__ == "__main__":
    main()
