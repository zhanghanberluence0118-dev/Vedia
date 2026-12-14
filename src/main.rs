#[tokio::main]
async fn main() {
    if let Err(err) = vedia::api::serve().await {
        eprintln!("Vedia 启动失败：{err}");
        std::process::exit(1);
    }
}
