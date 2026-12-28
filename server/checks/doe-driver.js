/** Count submissions after Doe's validation. Its public queue wait also resolves on device loss. The driver wait rejects. */
export function observeDriver(driver, counts, write) {
  const { submit } = driver;
  driver.submit = function (buffers) {
    const result = submit.call(this, buffers);
    if (buffers.length) {
      counts.submitted++;
      write(counts);
      this.onSubmittedWorkDone().then(() => {
        counts.finished++;
        write(counts);
      }, () => { /* A failed wait cannot establish completion. */ });
    }
    return result;
  };
}
